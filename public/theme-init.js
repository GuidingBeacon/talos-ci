// Apply the saved appearance before the app or its styles render.
(() => {
  let preference = "light";
  try {
    const saved = localStorage.getItem("relay-theme");
    if (["light", "dark", "system"].includes(saved)) preference = saved;
  } catch {
    // Appearance still works when browser storage is unavailable.
  }
  const resolved = preference === "system"
    ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light")
    : preference;
  document.documentElement.dataset.themePreference = preference;
  document.documentElement.dataset.theme = resolved;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", resolved === "light" ? "#f8f9fc" : "#09090f");
})();
