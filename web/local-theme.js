// Applies the app's light or dark look before the page paints. The native app passes the
// resolved appearance as `?theme=light|dark`; in-page navigation keeps it for the session.
(() => {
    const storageKey = 'local-pdf-app-theme';
    const themes = new Set(['light', 'dark']);
    let theme = new URLSearchParams(location.search).get('theme');
    try {
        if (themes.has(theme)) sessionStorage.setItem(storageKey, theme);
        else theme = sessionStorage.getItem(storageKey);
    } catch (error) {
        // Storage can be unavailable; the URL parameter alone still applies.
    }
    if (!themes.has(theme)) return;
    const root = document.documentElement;
    const page = location.pathname.split('/').pop();
    if (page === 'local-tools.html') root.dataset.page = 'local-tools';
    if (page === 'pdf-images.html') root.dataset.page = 'pdf-images';
    root.dataset.theme = theme;
    root.dataset.appTheme = theme;
    root.style.colorScheme = theme;
    console.assert(root.dataset.theme === theme, 'The app theme was not applied');
})();
