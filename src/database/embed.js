// Web Worker: считает вектор запроса в фоновом потоке, чтобы страница не зависала
import { AutoConfig, AutoModel, AutoTokenizer, env } from "@huggingface/transformers";
const ID = "onnx-community/embeddinggemma-2-ONNX";
Object.assign(env, { allowLocalModels: true, allowRemoteModels: false, localModelPath: "/models/", useBrowserCache: false });
// движок берётся из node_modules, без интернета; в сборке по умолчанию (asyncify) нет CPU-ядра GatherBlockQuantized, в обычной есть
import mjs from "onnxruntime-web/ort-wasm-simd-threaded.mjs?url";
import wasm from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
env.backends.onnx.wasm.wasmPaths = { mjs, wasm };
let loading;
const load = () => loading ??= (async () => {
    const config = await AutoConfig.from_pretrained(ID);
    config.vision_config = config.audio_config = null; // фото уже посчитаны: их кодировщики в память не грузим
    return Promise.all([AutoTokenizer.from_pretrained(ID), AutoModel.from_pretrained(ID, { config, dtype: "q4", device: "wasm" })]);
})().catch(e => { loading = null; throw e; });
onmessage = async ({ data }) => {
    try {
        const [tokenizer, model] = await load();
        const { sentence_embedding } = await model(tokenizer(`task: search result | query: ${data}`));
        const v = sentence_embedding.data.slice(0, 256); // та же длина, что в index-photos.mjs
        const n = Math.hypot(...v) || 1;
        postMessage({ vector: Array.from(v, x => x / n) });
    } catch (error) { postMessage({ error: String(error.message || error) }); }
};
