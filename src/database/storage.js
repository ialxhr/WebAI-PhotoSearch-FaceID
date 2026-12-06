// Всё лежит файлами в выбранной папке (backup в папке программы), без базы в браузере
const FILE = "photos-index.json";
let directory = null;

export async function readJSON(name, from = directory) {
    if (!from) return null;
    try { return JSON.parse(await (await (await from.getFileHandle(name)).getFile()).text()); }
    catch (error) {
        if (error.name === "NotFoundError") return null; // файла ещё нет; повреждённый файл — это ошибка
        throw error;
    }
}

export async function writeJSON(name, data) {
    const writable = await (await directory.getFileHandle(name, { create: true })).createWritable();
    try {
        await writable.write(JSON.stringify(data));
        await writable.close(); // старый файл заменяется только здесь
    } catch (error) {
        await writable.abort();
        throw error;
    }
}

export async function readIndex(from = directory) {
    if (!from) return null;
    const data = await readJSON(FILE, from);
    if (data && !Array.isArray(data.photos)) throw new Error("Неверный формат " + FILE);
    return data?.photos ?? [];
}

export async function openIndex() {
    const picked = await window.showDirectoryPicker({ id: "webai-backup", mode: "readwrite" }); // запись нужна для тегов
    const photos = await readIndex(picked);
    directory = picked;
    return photos;
}
