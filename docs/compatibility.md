# Compatibilidad y estado

El objetivo es Polymer 1 y 2 en navegadores actuales con sus polyfills,
con Node 24+ para ejecutar la CLI. Esta versión es una implementación funcional
en desarrollo, no una afirmación de paridad completa con Polymer CLI 1.9.11.

| Área | Disponible | Límites actuales |
| --- | --- | --- |
| Runtime | ESM y APIs de Node 24, versiones fijadas | Las versiones futuras necesitan pruebas; engines no prueba compatibilidad |
| init | Aplicación o elemento Polymer 1 y 2, plantilla local posicional, sin sobrescritura | No incluye los catálogos remotos ni generadores Polymer 3 |
| install | Bower 1.8.14, npm, alias `i`, dry-run, ignore-scripts, offline y variantes Bower | El servidor no abre automáticamente un puerto para cada variante |
| serve | Vite, HTML Imports, scripts clásicos, módulos, /components, .bowerrc.directory, recarga completa, proxy HTTP, TLS con certificado explícito y compilación ES5 de scripts clásicos de Polymer 1 | La detección automática de compilación se limita a IE y EdgeHTML. Los módulos ESM siguen usando Vite |
| build | polymer.json, entrypoint, shell, fragments, sources, extraDependencies, múltiples builds y presets | No reproduce todas las estrategias avanzadas de polymer-bundler; conserva originales |
| JavaScript | Bundles ESM con Rolldown, scripts clásicos minificados sin renombrar globals ni eliminar efectos | No transforma automáticamente módulos AMD ni import.meta heredado |
| HTML/CSS | Minificación, agrupación de imports dentro de documentos importados, URLs y assetpath | base href distinto de / en fuentes requiere adaptación explícita; URLs calculadas necesitan sources/extraDependencies |
| Salida | build/<nombre>, out-dir, nombre de variante, base-path, auto-base-path, prefetch, push manifest | No usa flags de build desconocidos silenciosamente |
| Service worker | Precache y caché de runtime GET del mismo origen, nombre por contenido, aislamiento por scope | No importa configuraciones arbitrarias de sw-precache; el registro en la app sigue siendo explícito |
| test HTML | Vitest dirige Chromium, Mocha TDD/BDD, Chai, Sinon, fixture, flush, waitFor, WCT.loadSuites y aceptación de `--skip-selenium-install` | Plugins, Selenium, Sauce, a11ySuite, replace/stub de WCT y configuraciones wct.conf requieren adaptación |
| test nuevo | Specs Vitest y modo Browser con Playwright, iframe aislado para Polymer, watch | Firefox/WebKit requieren instalar sus binarios y ejecutar sus pruebas |
| analyze | Metadatos con identificador de esquema 1.0.0 y grafo opcional | El motor propio cubre un subconjunto de los metadatos de la CLI antigua |
| lint | Bindings y llamadas, delimitadores, nombres, orden de registro, ortografía de behaviors, elementos sin definición, callbacks, extensiones nativas y autofix de CSS, estilos y atributos de dom-module | Los grupos polymer-1/2/2-hybrid/3 seleccionan un subconjunto de reglas; las ediciones interactivas y el resto de las reglas históricas requieren implementación |
| migrar | Un componente Polymer 1 o 2 a Lit, con vista previa, dom-if con restamp, dom-repeat básico y bindings nativos | Los casos que requieren cambios semánticos se reportan antes de generar archivos |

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

## Dependencias del paquete y de las aplicaciones

La CLI usa Babel y parse5 para el análisis semántico, el lint y la conversión a
Lit. El paquete npm contiene el código de la CLI y la documentación. Los
fixtures con Polymer, las copias históricas bajo `vendor/` y los informes bajo
`analysis/` quedan fuera del paquete npm. Bower se conserva para instalar
dependencias de proyectos existentes. Cada aplicación controla sus versiones
de Polymer, Web Components y Lit.

La exclusión de `polymer-analyzer` y `polymer-linter` del manifiesto y del
lockfile se puede verificar con `npm ls --all`. La auditoría del árbol de producción con `npm audit --omit=dev` devuelve cero
avisos tras actualizar `glob` y `minimatch` dentro de Mocha. El resultado corresponde
a los avisos del registro para el árbol fijado en el lockfile.
