// Emscripten modules of ../wasm/<st|mt>/ (scripts/build_core_wasm.sh); precise type in decoder.ts
declare module "*/av2js_decoder.mjs" {
  const create: () => Promise<unknown>;
  export default create;
}
