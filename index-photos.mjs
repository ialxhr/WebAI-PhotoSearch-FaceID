// Индексация без браузера: нативный движок считает несколькими потоками и не делит память со страницей
// Запуск: node index-photos.mjs photos 1   (папка с фото, сколько новых фото обработать)
import { readFile, writeFile, rename, readdir, stat, mkdir, copyFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AutoConfig, AutoModel, AutoProcessor, RawImage, env } from "@huggingface/transformers";
import { scanFaces } from "./index-faces.mjs";

const root = path.dirname(fileURLToPath(import.meta.url));
const folder = path.resolve(process.argv[2] ?? path.join(root, "photos"));
const limit = Number(process.argv[3]) || Infinity;
const indexFile = path.join(root, "backup", "photos-index.json");
const ID = "onnx-community/embeddinggemma-2-ONNX";
// детализация фото: 70, 140 или 280. Больше = точнее, но заметно медленнее; при смене фото пересчитываются
const TOKENS = 140;
Object.assign(env, { allowRemoteModels: false, localModelPath: path.join(root, "public", "models") });

let saved = [];
try { saved = JSON.parse(await readFile(indexFile, "utf8")).photos; }
catch (error) { if (error.code !== "ENOENT") throw error; } // повреждённый индекс не затираем
const index = new Map(saved.map(p => [p.id, p]));
// через временный файл: закрытие окна во время записи не испортит индекс
async function save() {
    await mkdir(path.dirname(indexFile), { recursive: true });
    await writeFile(indexFile + ".tmp", JSON.stringify({ application: "WebAI Photo Search", version: 1, photos: [...index.values()] }));
    await rename(indexFile + ".tmp", indexFile);
}
if (!(await stat(folder).catch(() => null))?.isDirectory()) {
    console.log("Папка не найдена: " + folder);
    process.exit(1);
}

const todo = [], all = [], found = new Set();
for (const relative of await readdir(folder, { recursive: true })) {
    const format = path.extname(relative).slice(1).toLowerCase();
    if (!["jpg", "jpeg", "png", "webp", "gif"].includes(format)) continue;
    const file = path.join(folder, relative), info = await stat(file);
    const id = [path.basename(folder), ...relative.split(path.sep)].join("/"); // как webkitRelativePath в браузере
    const record = { id, path: id, name: path.basename(file), format, size: info.size, lastModified: Math.floor(info.mtimeMs), tokens: TOKENS };
    found.add(id);
    all.push([file, record]);
    const old = index.get(id);
    if (!(old?.vector && (old.tokens ?? 70) === TOKENS && old.size === record.size && old.lastModified === record.lastModified)) todo.push([file, record]);
}
// убираем из индекса удалённые фото; пустая папка (например, файлы временно перенесли) ничего не стирает
const prefix = path.basename(folder) + "/";
const gone = found.size ? [...index.keys()].filter(id => id.startsWith(prefix) && !found.has(id)) : [];
if (gone.length) {
    await copyFile(indexFile, indexFile + ".bak"); // векторы считаются долго: оставляем копию до удаления
    gone.forEach(id => index.delete(id));
    await save();
    console.log(`Убрано из индекса удалённых фото: ${gone.length}`);
}
const total = Math.min(limit, todo.length);
console.log(total ? `Фото к обработке: ${todo.length}, сейчас: ${total} (детализация ${TOKENS})` : "Новых фото нет, индекс актуален");
// каждый шаг печатается с расходом памяти: видно, где и из-за чего встало
const step = text => console.log(`${new Date().toLocaleTimeString()} ${text} (память: ${Math.round(process.memoryUsage().rss / 1e6)} МБ)`);
let errors = 0, done = 0, spent = 0;
const ready = found.size - todo.length; // уже актуальные: с ними счётчик показывает всю папку, а не только остаток
if (total) {
    step("Загрузка модели...");
    const config = await AutoConfig.from_pretrained(ID);
    config.audio_config = null; // аудио не грузим
    const processor = await AutoProcessor.from_pretrained(ID);
    processor.image_processor.max_soft_tokens = TOKENS;
    const model = await AutoModel.from_pretrained(ID, { config, dtype: "q4", device: "cpu" });
    step("Модель загружена");

    for (const [i, [file, record]] of todo.slice(0, total).entries()) {
        step(`${record.name}: считаю ${i + 1} из ${total}, всего готово ${ready + done} из ${found.size}`);
        const start = Date.now();
        try {
            const image = await RawImage.fromBlob(new Blob([await readFile(file)]));
            const { sentence_embedding } = await model(await processor(null, image));
            const v = sentence_embedding.data.slice(0, 256); // Matryoshka: 256 из 768 чисел почти без потери качества
            const n = Math.hypot(...v) || 1;
            record.vector = Array.from(v, x => x / n);
        } catch (error) {
            errors++;
            console.error(`Ошибка ${record.name}: ${error.message}`);
            continue;
        }
        index.set(record.id, record);
        await save();
        done++;
        spent += Date.now() - start;
        const left = Math.ceil((spent / done) * (total - i - 1) / 60000);
        step(`Переиндексировано ${done} из ${total}, всего готово ${ready + done} из ${found.size}, осталось примерно ${left} мин`);
    }
    await model.dispose(); // освобождаем память перед поиском лиц
}
const faces = await scanFaces(all, root, limit);
console.log(`Конец. Обработано: ${done}, ошибок: ${errors}, всего готово ${ready + done} из ${found.size}; ${faces}`);
