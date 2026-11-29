# Compatibilidad y estado

El objetivo acordado es Polymer 1 en navegadores actuales con sus polyfills,
con Node 24+ para ejecutar la CLI. Esta versión es una implementación funcional
en desarrollo, no una afirmación de paridad completa con Polymer CLI 1.9.11.

| Área | Disponible | Límites actuales |
| --- | --- | --- |
| Runtime | ESM y APIs de Node 24, versiones fijadas | Las versiones futuras necesitan pruebas; engines no prueba compatibilidad |
| init | Aplicación o elemento Polymer 1, plantilla local, sin sobrescritura | No incluye los catálogos remotos ni generadores Polymer 2/3 |
| install | Bower 1.8.14, npm, dry-run, ignore-scripts | No incorpora el gestor histórico de variantes de dependencias |
| serve | Vite, HTML Imports, scripts clásicos, módulos, /components, .bowerrc.directory, recarga completa | No replica compile-on-the-fly ES5, variantes, proxy/TLS/Sauce de la CLI antigua |
| build | polymer.json, entrypoint, shell, fragments, sources, extraDependencies, múltiples builds y presets | No reproduce todas las estrategias avanzadas de polymer-bundler; conserva originales |
| JavaScript | Bundles ESM con Rolldown, scripts clásicos minificados sin renombrar globals ni eliminar efectos | No transforma automáticamente módulos AMD ni import.meta heredado |
| HTML/CSS | Minificación, agrupación de imports dentro de documentos importados, URLs y assetpath | base href distinto de / en fuentes requiere adaptación explícita; URLs calculadas necesitan sources/extraDependencies |
| Salida | build/<nombre>, out-dir, nombre de variante, base-path, prefetch, push manifest | No usa flags de build desconocidos silenciosamente |
| Service worker | Precache y caché de runtime GET del mismo origen, nombre por contenido, aislamiento por scope | No importa configuraciones arbitrarias de sw-precache; el registro en la app sigue siendo explícito |
| test HTML | Vitest dirige Chromium, Mocha TDD/BDD, Chai, Sinon, fixture, flush, waitFor, WCT.loadSuites | No es el WCT completo; plugins, Selenium, Sauce, a11ySuite, replace/stub de WCT y configuraciones wct.conf requieren adaptación |
| test nuevo | Specs Vitest y modo Browser con Playwright, iframe aislado para Polymer, watch | Firefox/WebKit requieren instalar sus binarios y ejecutar sus pruebas |
| analyze | Metadatos originales schema_version 1.0.0 con polymer-analyzer; --format graph para el grafo moderno | El motor semántico heredado conserva sus límites de sintaxis; el grafo usa un parser actualizado |
| lint | Reglas originales polymer-1/2/3, --rules, --input, --fix, --edits, --watch, ignoreWarnings | No incluye el asistente interactivo de selección de ediciones; --edits permite elegirlas explícitamente |

## Opciones de build

Se aceptan `name`, `preset`, `bundle`, `js.minify`, `js.compile`, `css.minify`,
`html.minify`, `addServiceWorker`, `addPushManifest`, `insertPrefetchLinks`,
`basePath` y `browserCapabilities` en cada build. `browserCapabilities` se conserva
como metadato; no selecciona ni transpila automáticamente según el navegador.
Las estrategias objeto para bundle y las opciones desconocidas generan error.

`es6-bundled` y `es6-unbundled` activan minificación. El preset heredado
`es5-bundled` activa Babel para scripts clásicos; no es una garantía de ejecución
en navegadores sin módulos nativos y no forma parte del objetivo de navegador.

`sources` y `extraDependencies` aceptan patrones y exclusiones `!patrón`. Las
referencias reales del grafo siguen incluyendo dependencias necesarias aunque
no pertenezcan a los patrones de fuentes.

## Criterio de migración completa

Queda pendiente antes de declarar paridad total:

1. Ampliar el corpus con más aplicaciones reales y configuraciones de componentes.
2. Cubrir o acordar reemplazos para las opciones de build/serve antiguas restantes,
   incluidos base paths complejos y configuraciones personalizadas de service worker.
3. Ampliar la validación de reglas semánticas y autofix a proyectos adicionales y sintaxis moderna combinada con HTML Imports.
4. Migrar las APIs WCT adicionales que utilicen las aplicaciones objetivo.
5. Ejecutar la matriz de CI en los tres sistemas operativos y probar cada navegador
   que se quiera declarar compatible.
6. Resolver la distribución y publicación del paquete; permanece privado y no publicado.

No se convierte un resultado de sintaxis válido en una afirmación de que toda la
aplicación funciona: esa evidencia procede de las pruebas de navegador.

## Motores semánticos heredados

polymer-analyzer 3.2.4 y polymer-linter 3.0.1 se ejecutan en un worker con límite
de memoria/tiempo y un loader restringido a archivos del proyecto. Conservan el
conocimiento específico de Polymer; no ejecutan el build ni el servidor antiguo.
Se reemplaza babel-traverse 6 por @babel/traverse 7.29.7 mediante un alias y se
fija trim-newlines 3.0.1. Las pruebas cubren bindings, behaviors y autofix con
estos reemplazos. Esto no constituye una auditoría de seguridad completa.

Las correcciones se basan en los avisos públicos:
- https://github.com/advisories/GHSA-67hx-6x53-jw92
- https://github.com/advisories/GHSA-7p7h-4mm5-852v

La auditoría de npm con red no se ejecutó: la revisión automática rechazó el
envío del árbol de dependencias. La comprobación offline sin avisos disponibles
no se interpreta como prueba de ausencia de vulnerabilidades.
