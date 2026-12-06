// Теги людей: faces.json пишет index-faces.mjs, а people.json (ваши решения) — только браузер, поэтому пересчёт их не затрёт
import { readJSON, writeJSON } from "./database/storage.js";

// сходство лиц: от SURE тег ставится сам, от DOUBT до SURE спрашиваем (порог из примера OpenCV — 0.363)
const SURE = 0.5, DOUBT = 0.3;
let photos = {}, decisions = null, views = new Map(), saving = Promise.resolve();

export const personFilter = document.createElement("select");
personFilter.setAttribute("aria-label", "Человек на фото");

export async function loadFaces() {
    decisions = null; // пока теги не прочитаны, в файл ничего не пишем
    photos = (await readJSON("faces.json"))?.photos ?? {};
    decisions = (await readJSON("people.json"))?.faces ?? {};
    update();
}

function update() {
    const all = Object.values(photos).flatMap(photo => photo.faces);
    // образцы — только подтверждённые вами лица: автотеги не размножают свои ошибки
    const samples = all.filter(face => decisions[face.key]?.name);
    views = new Map(all.map(face => {
        const own = decisions[face.key];
        if (own?.name) return [face.key, { name: own.name, state: "confirmed" }];
        let name = null, score = DOUBT;
        for (const sample of samples) {
            const other = decisions[sample.key].name;
            if (own?.not?.includes(other)) continue;
            const similar = face.vector.reduce((sum, x, i) => sum + x * sample.vector[i], 0);
            if (similar >= score) [name, score] = [other, similar];
        }
        return [face.key, { name, score, state: !name ? "unknown" : score >= SURE ? "auto" : "doubt" }];
    }));
    const selected = personFilter.value;
    const names = [...new Set(Object.values(decisions).map(d => d.name).filter(Boolean))].sort((a, b) => a.localeCompare(b, "ru"));
    personFilter.replaceChildren(new Option("Все люди", ""), ...names.map(name => new Option(name, name)));
    personFilter.value = names.includes(selected) ? selected : "";
}

// 0 — человека на фото нет, 1 — есть, 2 — под вопросом
export function presence(id, person) {
    const found = (photos[id]?.faces ?? []).map(face => views.get(face.key)).filter(view => view?.name === person);
    return !found.length ? 0 : found.some(view => view.state !== "doubt") ? 1 : 2;
}

function decide(key, name, yes) {
    const own = decisions[key] ??= {};
    own.not = (own.not ?? []).filter(other => other !== name);
    if (yes) own.name = name;
    else {
        own.not.push(name);
        if (own.name === name) delete own.name;
    }
    update();
    // обновляем только подписи: перерисовка галереи заново декодировала бы все фото
    document.querySelectorAll("[data-face]").forEach(fill);
    saving = saving.then(() => writeJSON("people.json", { faces: decisions })).catch(error => alert("Тег не сохранён: " + error.message));
}

function button(text, title, onclick) {
    const element = Object.assign(document.createElement("button"), { type: "button", textContent: text, title, onclick });
    element.setAttribute("aria-label", title);
    return element;
}

function fill(label) {
    const key = label.dataset.face, view = views.get(key);
    if (!view) return;
    const { name, score, state } = view;
    const ask = text => button(text, "Подписать лицо", () => {
        const typed = prompt("Кто это?")?.trim();
        if (typed) decide(key, typed, true);
    });
    if (state === "unknown") return label.replaceChildren(ask("кто это?"));
    const percent = Math.round(score * 100);
    const text = state === "confirmed" ? name : state === "auto" ? `${name} (авто, ${percent}%)` : `${name}? (${percent}%)`;
    const no = button("✗", `Нет, это не ${name}`, () => decide(key, name, false));
    if (state === "confirmed") return label.replaceChildren(text + " ", no);
    label.replaceChildren(text + " ", button("✓", `Да, это ${name}`, () => decide(key, name, true)), no, ask("другой"));
}

export function attachFaces(card, id, img) {
    if (!decisions) return;
    for (const face of photos[id]?.faces ?? []) {
        const row = document.createElement("div"), canvas = document.createElement("canvas"), label = document.createElement("span");
        canvas.width = canvas.height = 56;
        const [x, y, w, h] = face.box;
        if (img.src) img.addEventListener("load", () => canvas.getContext("2d").drawImage(img,
            x * img.naturalWidth, y * img.naturalHeight, w * img.naturalWidth, h * img.naturalHeight, 0, 0, 56, 56), { once: true });
        label.dataset.face = face.key;
        fill(label);
        row.append(canvas, " ", label);
        card.append(row);
    }
}
