// Вкладка «Подключение»: провайдер, адрес и ключ. Ключ уходит на свой сервер и обратно не приходит.

const $ = (id) => document.getElementById(id);

export function connectionPanel({ changed }) {
  let config = null;
  const current = () => config.providers.find((p) => p.id === $("api-provider").value);

  function draw() {
    const p = current();
    $("api-url").value = p.url;
    $("api-url").disabled = !p.editable || !config.local;
    $("api-key").value = "";
    $("api-key").placeholder = p.hasKey ? "Ключ сохранён; введите новый, чтобы заменить" : p.id === "gigachat" ? "Вставьте Authorization Key" : p.needsKey ? "Вставьте ключ" : "Обычно не нужен";
    for (const id of ["api-provider", "api-key", "api-save", "api-clear-key"]) $(id).disabled = !config.local;
    $("api-clear-key").hidden = !p.hasKey;
    $("api-note").textContent = !config.local ? "Настройки подключения меняются только на компьютере с сервером."
      : p.id === "lmstudio" ? "Локальная модель: текст игры никуда не уходит."
        : "Текст сцены, карточек и ваши сообщения отправляются провайдеру. Ход — это обычно 5–8 запросов, жёсткий лимит по умолчанию 12; у платных моделей это деньги.";
  }

  async function send(extra) {
    const response = await fetch("/api/config", {
      method: "PUT", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: $("api-provider").value, url: $("api-url").value, ...extra })
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error?.message ?? response.status);
    config = data;
    draw();
    await changed(config);
  }

  async function load() {
    config = await (await fetch("/api/config")).json();
    $("api-provider").replaceChildren(...config.providers.map((p) => new Option(p.title, p.id)));
    $("api-provider").value = config.provider;
    draw();
    await changed(config);
  }

  const run = (extra) => send(extra).catch((error) => { $("model-status").textContent = error.message; });
  $("api-provider").addEventListener("change", draw);
  $("api-save").addEventListener("click", () => run({ key: $("api-key").value }));
  $("api-clear-key").addEventListener("click", () => run({ clearKey: true }));
  return { load };
}
