import { test, expect, mock } from "bun:test";
mock.module("@/integrations/supabase/client", () => ({ supabase: {} }));
const { fotosDoItem } = await import("../src/lib/inventario.ts");

test("cada produto permite no máximo três fotos", () => {
  expect(fotosDoItem({ foto_url: null, foto_urls: ["a.jpg", "b.jpg", "c.jpg", "d.jpg"] })).toEqual(["a.jpg", "b.jpg", "c.jpg"]);
});

test("mantém a foto original de produtos antigos", () => {
  expect(fotosDoItem({ foto_url: "original.jpg", foto_urls: [] })).toEqual(["original.jpg"]);
});
