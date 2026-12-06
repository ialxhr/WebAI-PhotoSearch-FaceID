// Кнопка "Обновить индекс": браузер сам не может запускать программы, это делает dev-сервер Vite
import { spawn } from "node:child_process";

let running = false;
function runIndexer(req, res, root) {
    const { host = "", origin } = req.headers;
    const reply = (code, text) => { res.writeHead(code, { "Content-Type": "text/plain; charset=utf-8" }); res.end(text); };
    // только наша страница: чужой сайт не пройдёт проверку Origin, подмена DNS не пройдёт проверку Host
    if (req.method !== "POST" || !/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) || origin !== `http://${host}`) return reply(403, "Запрещено");
    const folder = new URL(req.url, "http://localhost").searchParams.get("folder");
    if (!folder) return reply(400, "Не указана папка");
    if (running) return reply(409, "Индексация уже идёт"); // две копии модели не влезут в память
    running = true;
    res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" });
    res.write("Запускаю индексатор...\n");
    // аргументы массивом, без командной оболочки: путь не может выполниться как команда
    const child = spawn(process.execPath, ["index-photos.mjs", folder], { cwd: root });
    // не pipe: если вкладку закрыли, вывод всё равно вычитывается и индексатор не зависает
    child.stdout.on("data", data => res.write(data));
    child.stderr.on("data", data => res.write(data));
    child.on("error", error => res.write(error.message + "\n"));
    child.on("close", code => { running = false; res.end(code ? `Индексатор завершился с ошибкой (код ${code})\n` : ""); });
}

export default {
    // не следить за индексом, моделью и фото: лишняя память, а на Windows слежка может мешать замене файла
    server: { watch: { ignored: ["**/backup/**", "**/public/models/**", "**/photos/**"] } },
    plugins: [{
        name: "photo-indexer",
        configureServer: server => { server.middlewares.use("/api/index", (req, res) => runIndexer(req, res, server.config.root)); }
    }]
};
