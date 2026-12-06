import { openIndex, readIndex } from "./database/storage.js";
import { loadFaces, attachFaces, presence, personFilter } from "./faces.js";
import "./style.css";

const $ = id => document.getElementById(id);
const folderInput = $("folderInput"), searchInput = $("searchInput"), formatFilter = $("formatFilter");
const gallery = $("gallery"), status = $("status"), counter = $("counter"), databaseStatus = $("databaseStatus");
const loadDatabaseButton = $("loadDatabase"), refreshDatabaseButton = $("refreshDatabase");

let photos = [];
let selectedFiles = new Map();
let renderedUrls = [];
let queryVector = null;

// 24, а не 120: полноразмерные фото в галерее быстро съедают 4 ГБ
const MAX_VISIBLE = 24;
let shown = MAX_VISIBLE;
const similarity = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0); // векторы уже нормированы
let worker;
const formatSize = bytes => (bytes / 1024 / 1024).toFixed(2) + " МБ";

// Фото считает index-photos.mjs; здесь папка нужна только чтобы показать картинки
function showFolder() {
    selectedFiles = new Map(Array.from(folderInput.files, file => [file.webkitRelativePath || file.name, file]));
    renderPhotos();
}

// теги людей грузятся отдельно: их сбой не должен ломать поиск
async function refreshFaces() {
    try { await loadFaces(); }
    catch (error) { console.error(error); alert("Теги людей не загрузились: " + error.message); }
}

async function loadDatabase() {
    try {
        photos = await openIndex();
        await refreshFaces();
        databaseStatus.textContent = `В индексе: ${photos.length} фотографий`;
        status.textContent = "Индекс открыт. Теперь выберите папку с фотографиями.";
        renderPhotos();
    } catch (error) {
        console.error(error);
        status.textContent = "Не удалось открыть индекс: " + error.message;
    }
}

// Отрисовка галереи
function renderPhotos() {
    renderedUrls.forEach(url => URL.revokeObjectURL(url));
    renderedUrls = [];
    const query = searchInput.value.trim().toLowerCase();
    const format = formatFilter.value, person = personFilter.value;
    const filtered = photos.filter(photo =>
        (queryVector ? Boolean(photo.vector) :
            photo.name.toLowerCase().includes(query) || photo.path.toLowerCase().includes(query)) &&
        (format === "all" || photo.format === format || (format === "jpg" && photo.format === "jpeg")) && (!person || presence(photo.id, person)));
    if (queryVector) {
        // сходство считаем один раз на фото, а не на каждом сравнении сортировки
        const scores = new Map(filtered.map(p => [p, similarity(queryVector, p.vector)]));
        filtered.sort((a, b) => scores.get(b) - scores.get(a));
    } else if (person) filtered.sort((a, b) => presence(b.id, person) - presence(a.id, person)); // сначала те, что надо проверить
    counter.textContent = `Найдено: ${filtered.length} из ${photos.length}`;

    const fragment = document.createDocumentFragment();
    for (const photo of filtered.slice(0, shown)) {
        const card = document.createElement("article");
        card.className = "photo-card";
        const img = document.createElement("img");
        const file = selectedFiles.get(photo.path);
        if (file) {
            const url = URL.createObjectURL(file);
            renderedUrls.push(url);
            img.src = url;
            img.alt = photo.name;
            img.loading = "lazy";
        } else {
            img.alt = "Выберите папку для просмотра";
            img.style.objectFit = "contain";
        }
        const name = document.createElement("div");
        name.className = "photo-name";
        name.textContent = photo.name;
        const size = document.createElement("div");
        size.className = "photo-size";
        size.textContent = `${formatSize(photo.size)} · ${photo.format.toUpperCase()}`;
        card.append(img, name, size);
        attachFaces(card, photo.id, img);
        fragment.append(card);
    }
    gallery.replaceChildren(fragment);

    if (filtered.length > shown) {
        const more = document.createElement("button");
        more.textContent = `Показать ещё (осталось ${filtered.length - shown})`;
        more.onclick = () => { shown += MAX_VISIBLE; renderPhotos(); };
        gallery.append(more);
    }
}

formatFilter.after(personFilter);
personFilter.addEventListener("change", () => { shown = MAX_VISIBLE; renderPhotos(); });
folderInput.addEventListener("change", showFolder);
formatFilter.addEventListener("change", renderPhotos);
loadDatabaseButton.addEventListener("click", loadDatabase);
refreshDatabaseButton.addEventListener("click", updateIndex);

// Поиск по смыслу: Enter
searchInput.addEventListener("change", () => {
    const text = searchInput.value.trim();
    queryVector = null;
    shown = MAX_VISIBLE;
    if (!text) return renderPhotos();
    searchInput.disabled = true; // один запрос за раз
    status.textContent = "Считаю запрос, первый раз долго (загрузка модели)...";
    worker.postMessage(text);
});
function searchDone({ vector, error }) {
    searchInput.disabled = false;
    queryVector = vector ?? null;
    status.textContent = error ? "Ошибка ИИ, поиск по имени: " + error : "Поиск выполнен";
    renderPhotos();
}
function startWorker() {
    worker = new Worker(new URL("./database/embed.js", import.meta.url), { type: "module" });
    worker.onmessage = event => searchDone(event.data);
    worker.onerror = event => searchDone({ error: event.message || "фоновый поток не запустился" });
}
startWorker();

// Кнопка "Обновить индекс": запускает index-photos.mjs через dev-сервер и показывает его вывод
async function updateIndex() {
    // кавычки появляются при "Копировать как путь" в Проводнике
    const folder = prompt("Папка с фото: полный путь или путь от папки программы", "photos")?.trim().replace(/^"|"$/g, "");
    if (!folder) return;
    refreshDatabaseButton.disabled = loadDatabaseButton.disabled = searchInput.disabled = true;
    worker.terminate(); // выгружаем модель поиска: на 4 ГБ память нужна индексатору
    try {
        const response = await fetch("/api/index?folder=" + encodeURIComponent(folder), { method: "POST" });
        if (!response.ok) throw new Error(`${response.status} ${await response.text()}`);
        let log = "";
        for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
            log += chunk;
            status.textContent = log.trim().split("\n").at(-1);
        }
        console.log(log);
        const failed = log.includes("Индексатор завершился с ошибкой");
        if (failed) status.textContent = log.trim().split("\n").slice(-4).join(" | ");
        const fresh = await readIndex();
        if (fresh) {
            photos = fresh;
            await refreshFaces();
            databaseStatus.textContent = `В индексе: ${photos.length} фотографий`;
            renderPhotos();
        } else if (!failed) status.textContent += " Теперь откройте папку индекса.";
    } catch (error) {
        console.error(error);
        status.textContent = "Не удалось обновить индекс: " + error.message;
    } finally {
        startWorker();
        refreshDatabaseButton.disabled = loadDatabaseButton.disabled = searchInput.disabled = false;
    }
}
