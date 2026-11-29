// Helpers for Vitest Browser Mode. Run each component suite in an isolated iframe
// to keep Polymer 1's globals and custom-element registry away from the runner.
export async function createPolymerFrame(url, { timeout = 20000 } = {}) {
  const iframe = document.createElement('iframe');
  iframe.src = url;
  document.body.appendChild(iframe);
  try {
    await new Promise((accept, reject) => {
      const started = Date.now();
      const timer = setInterval(() => {
        try {
          const window = iframe.contentWindow;
          if (window?.Polymer && window.document.readyState === 'complete' && (!window.HTMLImports || window.HTMLImports.ready)) {
            clearInterval(timer); accept();
          } else if (Date.now() - started > timeout) { clearInterval(timer); reject(new Error(`Polymer no se inicializó en ${url}`)); }
        } catch (error) { clearInterval(timer); reject(error); }
      }, 20);
    });
    return { iframe, window: iframe.contentWindow, document: iframe.contentDocument, close() { iframe.remove(); } };
  } catch (error) { iframe.remove(); throw error; }
}
