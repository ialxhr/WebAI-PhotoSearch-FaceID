// Лица: YuNet находит их на фото, SFace превращает каждое в 128 чисел. Пишет только backup/faces.json
import { readFile, writeFile, rename, mkdir } from "node:fs/promises";
import path from "node:path";
import * as ort from "onnxruntime-node"; // уже стоит вместе с @huggingface/transformers, как и sharp
import sharp from "sharp";

const SIDE = 640, MIN_SCORE = 0.8, MIN_FACE = 40; // мелкие лица узнаются ненадёжно, не берём
// где должны оказаться глаза, нос и углы рта на кадре 112x112, которого ждёт SFace
const REFERENCE = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];

function overlap([ax, ay, aw, ah], [bx, by, bw, bh]) {
    const common = Math.max(0, Math.min(ax + aw, bx + bw) - Math.max(ax, bx)) * Math.max(0, Math.min(ay + ah, by + bh) - Math.max(ay, by));
    return common / (aw * ah + bw * bh - common);
}

async function detect(detector, { data, width, height }) {
    const scale = Math.min(SIDE / width, SIDE / height, 1), w = Math.round(width * scale), h = Math.round(height * scale);
    const small = await sharp(data, { raw: { width, height, channels: 3 } }).resize(w, h, { fit: "fill" }).raw().toBuffer();
    const input = new Float32Array(3 * SIDE * SIDE); // вне картинки остаются чёрные поля
    for (let y = 0; y < h; y++)
        for (let x = 0; x < w; x++)
            for (let c = 0; c < 3; c++) input[c * SIDE * SIDE + y * SIDE + x] = small[(y * w + x) * 3 + 2 - c]; // модель ждёт BGR
    const out = await detector.run({ [detector.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, SIDE, SIDE]) });
    const faces = [], unit = v => Math.min(1, Math.max(0, v));
    for (const stride of [8, 16, 32]) {
        const [cls, obj, box, kps] = ["cls", "obj", "bbox", "kps"].map(name => out[`${name}_${stride}`].data), cols = SIDE / stride;
        for (let i = 0; i < cols * cols; i++) {
            const score = Math.sqrt(unit(cls[i]) * unit(obj[i]));
            if (score < MIN_SCORE) continue;
            const col = i % cols, row = Math.floor(i / cols);
            const bw = Math.exp(box[i * 4 + 2]) * stride, bh = Math.exp(box[i * 4 + 3]) * stride;
            const corner = [(col + box[i * 4]) * stride - bw / 2, (row + box[i * 4 + 1]) * stride - bh / 2];
            const points = REFERENCE.map((_, n) => [(col + kps[i * 10 + 2 * n]) * stride / scale, (row + kps[i * 10 + 2 * n + 1]) * stride / scale]);
            faces.push({ score, box: [...corner, bw, bh].map(v => v / scale), points });
        }
    }
    const kept = []; // из пересекающихся рамок оставляем самую уверенную
    for (const face of faces.sort((a, b) => b.score - a.score)) if (kept.every(k => overlap(k.box, face.box) <= 0.3)) kept.push(face);
    return kept.filter(face => Math.min(face.box[2], face.box[3]) >= MIN_FACE);
}

async function describe(recognizer, { data, width, height }, points) {
    // поворот, масштаб и сдвиг, ставящие найденные точки на эталонные (как alignCrop в OpenCV)
    const mean = list => [0, 1].map(k => list.reduce((sum, p) => sum + p[k], 0) / list.length);
    const from = mean(points), to = mean(REFERENCE);
    let a = 0, b = 0, d = 0;
    points.forEach(([x, y], i) => {
        const px = x - from[0], py = y - from[1], qx = REFERENCE[i][0] - to[0], qy = REFERENCE[i][1] - to[1];
        a += px * qx + py * qy; b += px * qy - py * qx; d += px * px + py * py;
    });
    a /= d; b /= d;
    const k = a * a + b * b, input = new Float32Array(3 * 112 * 112);
    const pixel = (x, y, c) => x >= 0 && y >= 0 && x < width && y < height ? data[(y * width + x) * 3 + c] : 0;
    for (let v = 0; v < 112; v++)
        for (let u = 0; u < 112; u++) { // идём по пикселям результата и берём цвет из фото: без дыр
            const x = from[0] + (a * (u - to[0]) + b * (v - to[1])) / k, y = from[1] + (a * (v - to[1]) - b * (u - to[0])) / k;
            const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
            for (let c = 0; c < 3; c++)
                input[c * 12544 + v * 112 + u] = (pixel(x0, y0, c) * (1 - fx) + pixel(x0 + 1, y0, c) * fx) * (1 - fy)
                    + (pixel(x0, y0 + 1, c) * (1 - fx) + pixel(x0 + 1, y0 + 1, c) * fx) * fy;
        }
    const out = await recognizer.run({ [recognizer.inputNames[0]]: new ort.Tensor("float32", input, [1, 3, 112, 112]) });
    const vector = out[recognizer.outputNames[0]].data, n = Math.hypot(...vector) || 1;
    return Array.from(vector, x => Math.round(x / n * 1e5) / 1e5); // 5 знаков: файл вдвое меньше
}

export async function scanFaces(all, root, limit = Infinity) {
    const file = path.join(root, "backup", "faces.json"), models = path.join(root, "public", "models", "faces");
    let photos = {};
    try { photos = JSON.parse(await readFile(file, "utf8")).photos; }
    catch (error) { if (error.code !== "ENOENT") throw error; }
    const todo = all.filter(([, r]) => photos[r.id]?.size !== r.size || photos[r.id].lastModified !== r.lastModified);
    if (!todo.length) return "лица: новых фото нет";
    let detector, recognizer; // уровень 3: только ошибки, иначе SFace печатает сотни предупреждений
    try { [detector, recognizer] = await Promise.all(["yunet.onnx", "sface.onnx"].map(name => ort.InferenceSession.create(path.join(models, name), { logSeverityLevel: 3 }))); }
    catch (error) { return "лица пропущены, нет моделей в public/models/faces: " + error.message; }
    const batch = todo.slice(0, limit);
    let count = 0, errors = 0;
    await mkdir(path.dirname(file), { recursive: true });
    for (const [i, [source, record]] of batch.entries()) {
        try {
            // 1600 пикселей по длинной стороне хватает для лиц и бережёт память
            const { data, info } = await sharp(await readFile(source)).rotate().resize(1600, 1600, { fit: "inside", withoutEnlargement: true })
                .removeAlpha().toColourspace("srgb").raw().toBuffer({ resolveWithObject: true });
            const image = { data, width: info.width, height: info.height }, faces = [];
            for (const { box, points } of await detect(detector, image)) {
                const share = box.map((v, k) => Math.round(v / (k % 2 ? info.height : info.width) * 1e4) / 1e4); // доли кадра
                faces.push({ key: `${record.id}|${record.size}#${share[0]},${share[1]}`, box: share, vector: await describe(recognizer, image, points) });
            }
            photos[record.id] = { size: record.size, lastModified: record.lastModified, faces };
            await writeFile(file + ".tmp", JSON.stringify({ photos }));
            await rename(file + ".tmp", file);
            count += faces.length;
            console.log(`Лица: фото ${i + 1} из ${batch.length}, на нём лиц: ${faces.length}`);
        } catch (error) {
            errors++;
            console.error(`Лица, ошибка ${record.name}: ${error.message}`);
        }
    }
    return `лиц найдено: ${count}, ошибок: ${errors}`;
}
