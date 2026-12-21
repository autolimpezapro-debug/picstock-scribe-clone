import { createFileRoute, Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { useMemo, useRef, useState } from "react";
import {
  Camera,
  FileDown,
  Link2,
  Loader2,
  Plus,
  Search,
  Sheet as SheetIcon,
  Sparkles,
  Boxes,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { ItemCard } from "@/components/inventario/ItemCard";
import { ItemDialog, rascunhoDeItem, type Rascunho } from "@/components/inventario/ItemDialog";
import { FotoDialog } from "@/components/inventario/FotoDialog";
import { DuplicidadeDialog } from "@/components/inventario/DuplicidadeDialog";
import { candidatosDuplicidade } from "@/lib/similaridade";
import { analisarFoto, confirmarDuplicidade } from "@/lib/ai.functions";
import {
  atualizarItem,
  comprimirImagem,
  criarItem,
  enviarFoto,
  excluirItem,
  fileToBase64,
  fotosDoItem,
  listarItens,
  registrarMovimentacao,
  CATEGORIAS,
  type ItemComFoto,
} from "@/lib/inventario";

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [
      { title: "Inventário do Almoxarifado — foto, IA e contagem" },
      {
        name: "description",
        content:
          "Fotografe o material, a IA identifica e padroniza a descrição, e você controla quantidades e exporta em PDF, planilha ou link.",
      },
      { property: "og:title", content: "Inventário do Almoxarifado com IA" },
      { property: "og:type", content: "website" },
      {
        property: "og:description",
        content:
          "Cadastro de materiais por foto, descrição padronizada por IA, contagem de estoque e exportação em PDF, planilha e link.",
      },
      { name: "twitter:card", content: "summary_large_image" },
    ],
  }),
  component: Inventario,
});

const rascunhoVazio: Rascunho = {
  nome: "",
  descricao: "",
  categoria: "Outros",
  unidade: "un",
  codigo: "",
  localizacao: "",
  quantidade: 1,
  estoque_minimo: 0,
};

function Inventario() {
  const qc = useQueryClient();
  const analisar = useServerFn(analisarFoto);
  const checarDuplicidade = useServerFn(confirmarDuplicidade);
  const inputCamera = useRef<HTMLInputElement>(null);
  const inputGaleria = useRef<HTMLInputElement>(null);

  const [busca, setBusca] = useState("");
  const [categoria, setCategoria] = useState("todas");
  const [analisando, setAnalisando] = useState(false);
  const [enviandoFotos, setEnviandoFotos] = useState(false);
  const [dialogo, setDialogo] = useState(false);
  const [editando, setEditando] = useState<ItemComFoto | null>(null);
  const [rascunho, setRascunho] = useState<Rascunho>(rascunhoVazio);
  const [previas, setPrevias] = useState<string[]>([]);
  const [similares, setSimilares] = useState<string[]>([]);
  const [fotoPaths, setFotoPaths] = useState<string[]>([]);
  const [fotoAberta, setFotoAberta] = useState<ItemComFoto | null>(null);
  const [duplicado, setDuplicado] = useState<ItemComFoto | null>(null);
  const [dupInfo, setDupInfo] = useState<{ motivo: string; confianca: number }>({
    motivo: "",
    confianca: 0,
  });
  const [ajustandoDup, setAjustandoDup] = useState(false);

  const { data: itens = [], isLoading } = useQuery({ queryKey: ["itens"], queryFn: listarItens });

  const recarregar = () => qc.invalidateQueries({ queryKey: ["itens"] });

  const filtrados = useMemo(() => {
    const t = busca.trim().toLowerCase();
    return itens.filter((i) => {
      const okCat = categoria === "todas" || i.categoria === categoria;
      const okBusca =
        !t ||
        [i.nome, i.descricao, i.codigo, i.localizacao].some((v) => (v ?? "").toLowerCase().includes(t));
      return okCat && okBusca;
    });
  }, [itens, busca, categoria]);

  const resumo = useMemo(() => {
    const total = itens.length;
    const pecas = itens.reduce((s, i) => s + Number(i.quantidade), 0);
    const baixos = itens.filter((i) => i.quantidade > 0 && i.quantidade <= i.estoque_minimo).length;
    const zerados = itens.filter((i) => i.quantidade <= 0).length;
    return { total, pecas, baixos, zerados };
  }, [itens]);

  async function aoEscolherFoto(files: FileList | null | undefined) {
    const escolhidas = Array.from(files ?? []).slice(0, 3);
    if (!escolhidas.length) return;
    setAnalisando(true);
    try {
      const comprimidas = await Promise.all(escolhidas.map((file) => comprimirImagem(file)));
      setPrevias(comprimidas.map((foto) => URL.createObjectURL(foto)));
      const enviadas = await Promise.all(
        comprimidas.map(async (foto) => {
          const [base64, path] = await Promise.all([fileToBase64(foto), enviarFoto(foto, "jpg")]);
          return { base64, path };
        }),
      );
      const principal = enviadas[0];
      if (!principal) throw new Error("Não consegui preparar a foto.");
      setFotoPaths(enviadas.map((foto) => foto.path));
      const analise = await analisar({ data: { imageBase64: principal.base64, mimeType: "image/jpeg" } });
      setSimilares(analise.similares);
      setEditando(null);
      setRascunho({
        ...rascunhoVazio,
        nome: analise.nome,
        descricao: analise.descricao,
        categoria: CATEGORIAS.includes(analise.categoria) ? analise.categoria : "Outros",
        unidade: analise.unidade,
        codigo: analise.codigo,
      });

      const candidatos = candidatosDuplicidade(itens, {
        nome: analise.nome,
        descricao: analise.descricao,
        codigo: analise.codigo,
        marca: analise.marca,
      });

      if (candidatos.length) {
        const identico = candidatos.find((c) => c.pontuacao >= 0.98);
        let alvoId = identico?.id ?? null;
        let info = identico
          ? {
              motivo:
                "Foto, descrição, código e marca coincidem com um item já cadastrado — aumente o estoque em vez de cadastrar de novo.",
              confianca: 100,
            }
          : { motivo: "", confianca: 0 };

        if (!alvoId) {
          const conf = await checarDuplicidade({
            data: {
              imageBase64: principal.base64,
              mimeType: "image/jpeg",
              novo: {
                nome: analise.nome,
                descricao: analise.descricao,
                codigo: analise.codigo,
                marca: analise.marca,
              },
              candidatos: candidatos.map(({ id, nome, descricao, codigo }) => ({
                id,
                nome,
                descricao,
                codigo,
              })),
            },
          });
          alvoId = conf.id;
          info = { motivo: conf.motivo, confianca: conf.confianca };
        }

        const existente = alvoId ? itens.find((i) => i.id === alvoId) : undefined;
        if (existente) {
          setDupInfo(info);
          setDuplicado(existente);
          toast.warning("Este material já foi conferido — ajuste a quantidade.");
          return;
        }
      }

      setDialogo(true);
      toast.success(`Material identificado (${analise.confianca}% de certeza)`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Não consegui analisar a foto.");
    } finally {
      setAnalisando(false);
      if (inputCamera.current) inputCamera.current.value = "";
      if (inputGaleria.current) inputGaleria.current.value = "";
    }
  }

  async function adicionarFotos(files: FileList | null) {
    const escolhidas = Array.from(files ?? []).slice(0, 3 - previas.length);
    if (!escolhidas.length || enviandoFotos) return;
    setEnviandoFotos(true);
    try {
      const fotos = await Promise.all(escolhidas.map(async (file) => {
        const blob = await comprimirImagem(file);
        const path = await enviarFoto(blob, "jpg");
        return { path, previa: URL.createObjectURL(blob) };
      }));
      setFotoPaths((atuais) => [...atuais, ...fotos.map((foto) => foto.path)].slice(0, 3));
      setPrevias((atuais) => [...atuais, ...fotos.map((foto) => foto.previa)].slice(0, 3));
    } catch {
      toast.error("Não consegui adicionar as fotos. Tente novamente.");
    } finally {
      setEnviandoFotos(false);
    }
  }

  const salvar = useMutation({
    mutationFn: async (r: Rascunho) => {
      if (editando) {
        await atualizarItem(editando.id, { ...r, foto_url: fotoPaths[0] ?? null, foto_urls: fotoPaths });
        if (Number(r.quantidade) !== Number(editando.quantidade)) {
          await registrarMovimentacao(
            editando.id,
            "ajuste",
            Number(r.quantidade) - Number(editando.quantidade),
            "Edição manual",
          );
        }
      } else {
        await criarItem({ ...r, foto_url: fotoPaths[0] ?? null, foto_urls: fotoPaths });
      }
    },
    onSuccess: () => {
      toast.success("Item salvo no inventário.");
      setDialogo(false);
      setFotoPaths([]);
      setPrevias([]);
      setSimilares([]);
      setEditando(null);
      recarregar();
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Não foi possível salvar."),
  });

  async function ajustar(item: ItemComFoto, delta: number) {
    const nova = Math.max(0, Number(item.quantidade) + delta);
    try {
      await atualizarItem(item.id, { quantidade: nova });
      await registrarMovimentacao(item.id, delta > 0 ? "entrada" : "saida", delta, "Contagem rápida");
      recarregar();
    } catch {
      toast.error("Não consegui atualizar a quantidade.");
    }
  }

  async function confirmarAjusteDuplicado(novaQuantidade: number) {
    if (!duplicado) return;
    setAjustandoDup(true);
    try {
      const delta = novaQuantidade - Number(duplicado.quantidade);
      const fotosAtualizadas = Array.from(new Set([...fotosDoItem(duplicado), ...fotoPaths])).slice(0, 3);
      await atualizarItem(duplicado.id, {
        quantidade: novaQuantidade,
        foto_url: fotosAtualizadas[0] ?? duplicado.foto_url,
        foto_urls: fotosAtualizadas,
      });
      if (delta !== 0) {
        await registrarMovimentacao(
          duplicado.id,
          delta > 0 ? "entrada" : "saida",
          delta,
          "Conferência por foto (item já cadastrado)",
        );
      }
      toast.success(`Quantidade ajustada para ${novaQuantidade} ${duplicado.unidade}.`);
      setDuplicado(null);
      setPrevias([]);
      setFotoPaths([]);
      setSimilares([]);
      recarregar();
    } catch {
      toast.error("Não consegui ajustar a quantidade.");
    } finally {
      setAjustandoDup(false);
    }
  }

  async function remover(item: ItemComFoto) {
    if (!confirm(`Excluir "${item.nome}" do inventário?`)) return;
    try {
      await excluirItem(item.id);
      toast.success("Item excluído.");
      recarregar();
    } catch {
      toast.error("Não consegui excluir o item.");
    }
  }

  const [exportando, setExportando] = useState<"pdf" | "xls" | null>(null);

  async function exportar(tipo: "pdf" | "xls") {
    setExportando(tipo);
    try {
      const mod = await import("@/lib/exportar");
      if (tipo === "pdf") await mod.exportarPdf(filtrados);
      else mod.exportarPlanilha(filtrados);
      toast.success(tipo === "pdf" ? "PDF gerado com as fotos." : "Planilha gerada.");
    } catch {
      toast.error("Não consegui gerar o arquivo.");
    } finally {
      setExportando(null);
    }
  }

  async function copiarLink() {
    const url = `${window.location.origin}/publico`;
    try {
      if (navigator.share) await navigator.share({ title: "Inventário do Almoxarifado", url });
      else {
        await navigator.clipboard.writeText(url);
        toast.success("Link copiado para compartilhar.");
      }
    } catch {
      /* usuário cancelou */
    }
  }

  return (
    <div className="min-h-screen pb-28">
      <header className="topo-gradiente border-b border-border px-4 pb-4 pt-6">
        <div className="mx-auto max-w-3xl">
          <h1 className="text-2xl font-bold uppercase tracking-wide">Inventário do Almoxarifado</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Fotografe o material: a IA identifica e padroniza nome e descrição.
          </p>

          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <Resumo titulo="Itens" valor={resumo.total} icone={<Boxes className="size-4" />} />
            <Resumo titulo="Peças" valor={resumo.pecas} icone={<Sparkles className="size-4" />} />
            <Resumo
              titulo="Estoque baixo"
              valor={resumo.baixos}
              icone={<TriangleAlert className="size-4 text-warning" />}
            />
            <Resumo
              titulo="Zerados"
              valor={resumo.zerados}
              icone={<TriangleAlert className="size-4 text-destructive" />}
            />
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" disabled={!filtrados.length || !!exportando} onClick={() => exportar("pdf")}>
              {exportando === "pdf" ? <Loader2 className="size-4 animate-spin" /> : <FileDown className="size-4" />}
              PDF com fotos
            </Button>
            <Button size="sm" variant="secondary" disabled={!filtrados.length || !!exportando} onClick={() => exportar("xls")}>
              <SheetIcon className="size-4" />
              Planilha
            </Button>
            <Button size="sm" variant="secondary" onClick={copiarLink}>
              <Link2 className="size-4" />
              Link para compartilhar
            </Button>
            <Button size="sm" variant="ghost" asChild>
              <Link to="/publico">Ver página pública</Link>
            </Button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-3xl px-4 py-4">
        <div className="flex gap-2">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="pl-9"
              placeholder="Buscar material, código ou prateleira"
              value={busca}
              onChange={(e) => setBusca(e.target.value)}
            />
          </div>
          <Select value={categoria} onValueChange={setCategoria}>
            <SelectTrigger className="w-40">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="todas">Todas</SelectItem>
              {CATEGORIAS.map((c) => (
                <SelectItem key={c} value={c}>
                  {c}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="mt-4 space-y-3">
          {isLoading ? (
            <p className="py-10 text-center text-sm text-muted-foreground">Carregando inventário...</p>
          ) : filtrados.length === 0 ? (
            <div className="superficie rounded-lg p-8 text-center">
              <Camera className="mx-auto size-8 text-primary" />
              <p className="mt-3 text-sm text-muted-foreground">
                Nenhum material ainda. Toque em <strong>Fotografar material</strong> para começar.
              </p>
            </div>
          ) : (
            filtrados.map((item) => (
              <ItemCard
                key={item.id}
                item={item}
                onAjustar={ajustar}
                onEditar={(i) => {
                  setEditando(i);
                  setFotoPaths(fotosDoItem(i));
                  setPrevias(i.fotoSrcs);
                  setSimilares([]);
                  setRascunho(rascunhoDeItem(i));
                  setDialogo(true);
                }}
                onExcluir={remover}
                onVerFoto={setFotoAberta}
              />
            ))
          )}
        </div>
      </main>

      <div className="fixed inset-x-0 bottom-0 border-t border-border bg-card/95 p-3 backdrop-blur">
        <div className="mx-auto flex max-w-3xl gap-2">
          <Button className="flex-1" disabled={analisando} onClick={() => inputCamera.current?.click()}>
            {analisando ? <Loader2 className="size-4 animate-spin" /> : <Camera className="size-4" />}
            {analisando ? "Analisando foto..." : "Fotografar material"}
          </Button>
          <Button variant="secondary" disabled={analisando} onClick={() => inputGaleria.current?.click()}>
            <Sparkles className="size-4" />
            Galeria
          </Button>
          <Button
            variant="secondary"
            onClick={() => {
              setEditando(null);
              setPrevias([]);
              setFotoPaths([]);
              setSimilares([]);
              setRascunho(rascunhoVazio);
              setDialogo(true);
            }}
          >
            <Plus className="size-4" />
          </Button>
        </div>
      </div>

      <input
        ref={inputCamera}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => aoEscolherFoto(e.target.files)}
      />
      <input
        ref={inputGaleria}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        onChange={(e) => aoEscolherFoto(e.target.files)}
      />

      <ItemDialog
        aberto={dialogo}
        titulo={editando ? "Editar material" : "Novo material"}
        inicial={rascunho}
        previas={previas}
        similares={similares}
        salvando={salvar.isPending}
        enviandoFotos={enviandoFotos}
        onFotos={adicionarFotos}
        onFechar={() => setDialogo(false)}
        onSalvar={(r) => salvar.mutate(r)}
      />

      <FotoDialog item={fotoAberta} onFechar={() => setFotoAberta(null)} />

      <DuplicidadeDialog
        item={duplicado}
        fotoNova={previas[0] ?? null}
        motivo={dupInfo.motivo}
        confianca={dupInfo.confianca}
        salvando={ajustandoDup}
        onConfirmar={confirmarAjusteDuplicado}
        onCadastrarNovo={() => {
          setDuplicado(null);
          setDialogo(true);
        }}
        onFechar={() => setDuplicado(null)}
      />
    </div>
  );
}

function Resumo({ titulo, valor, icone }: { titulo: string; valor: number; icone: React.ReactNode }) {
  return (
    <div className="superficie rounded-lg px-3 py-2">
      <div className="flex items-center gap-1.5 text-[11px] uppercase text-muted-foreground">
        {icone}
        {titulo}
      </div>
      <div className="text-xl font-bold tabular-nums">{valor}</div>
    </div>
  );
}
