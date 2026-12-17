// Applies the saved (or system) colour theme before first paint and wires the
// header toggle. Loaded as a classic blocking script in <head>.
(() => {
  const KEY = "theme";
  const root = document.documentElement;
  const saved = (() => { try { return localStorage.getItem(KEY); } catch { return null; } })();
  const system = matchMedia("(prefers-color-scheme: dark)");

  const apply = (theme) => {
    root.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = theme === "dark" ? "#19191c" : "#fff8ef";
    const button = document.getElementById("theme-toggle");
    if (button) {
      const dark = theme === "dark";
      button.setAttribute("aria-pressed", String(dark));
      button.setAttribute("aria-label", dark ? "Switch to light mode" : "Switch to dark mode");
      button.textContent = dark ? "☀︎" : "☾";
    }
  };

  apply(saved === "dark" || saved === "light" ? saved : system.matches ? "dark" : "light");

  system.addEventListener("change", (event) => {
    let stored = null;
    try { stored = localStorage.getItem(KEY); } catch {}
    if (!stored) apply(event.matches ? "dark" : "light");
  });

  document.addEventListener("DOMContentLoaded", () => {
    apply(root.dataset.theme);
    document.getElementById("theme-toggle")?.addEventListener("click", () => {
      const next = root.dataset.theme === "dark" ? "light" : "dark";
      try { localStorage.setItem(KEY, next); } catch {}
      apply(next);
    });
  });
})();
