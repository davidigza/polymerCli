# Arquitectura de la migración

## Contrato

Polymer 1 y 2 con HTML Imports, Bower y sus versiones de webcomponentsjs deben funcionar en navegadores actuales. La CLI se ejecuta en Node 24+. El proyecto del usuario
mantiene sus componentes, scripts clásicos y polymer.json; no se convierte
implícitamente a Polymer 3, Lit o ESM.

## Capas

- `project.js`: configuración, rutas y fuentes. Admite bower.json sin package.json,
  componentDir y .bowerrc.directory.
- `graph.js` + `html.js`: parse5 para HTML y Babel para JavaScript. El grafo recoge
  imports y recursos estáticos; conserva URLs dinámicas como límites del análisis.
- `commands/serve.js`: Vite y un plugin para los documentos importados. Conserva
  scripts clásicos; los módulos reales pasan por la transformación de Vite.
  Expone /components/<nombre>/ y /components/<dependencia>/ sin montar carpetas
  exteriores al proyecto. Los cambios de componentes provocan recarga completa.
- `commands/build.js`: variantes independientes, fuentes y extraDependencies,
  imports HTML agrupados dentro de documentos importados, módulos con Rolldown,
  minificación conservadora de scripts clásicos con Rolldown/Oxc, CSS con
  Lightning CSS y HTML con html-minifier-terser. Los módulos generados usan
  `_polymer/`; no se aplica tree shaking a scripts Polymer por sus efectos globales.
- `commands/test.js`: API de Vitest, proyecto de pruebas HTML y proyecto de specs
  nativas. `runtime/legacy-tests.js` dirige Chromium y presenta los fallos a Vitest.
  `runtime/wct-browser.js` adapta las APIs WCT indicadas en la matriz.
- `commands/init.js`: plantillas Polymer 1 y 2 locales; evita sobrescribir archivos.
- `commands/install.js`: Bower para manifests heredados y npm para package.json.
  Se mantienen como procesos separados, sin invocar polymer-cli antiguo.
- `commands/analyze.js`: grafo y comprobaciones estáticas con parsers actuales.
- `component.js` y `commands/semantic.js`: extracción de registros Polymer 1 y
  clases Polymer 2 con Babel. Los checks de plantillas usan parse5 y el grafo
  local. El lint aplica las correcciones de su conjunto de reglas y vuelve a
  analizar el archivo después de escribirlo.
- `commands/migrate.js`: convierte un componente por invocación. Usa los AST
  de JavaScript y HTML para generar un módulo Lit y reporta construcciones que
  requieren adaptación manual antes de escribir.

Las dependencias pesadas se cargan al ejecutar cada comando. Las versiones se fijan
con package-lock.json. Babel 7 actualizado permite ejecutar desde Node 24.0;
Babel 8 exige una versión menor de Node 24 más reciente.

## Orden y URLs en HTML Imports

Un import no bloquea la ejecución de scripts del documento principal cuando lo
implementa el polyfill. Aplanar un componente dentro de index.html puede ejecutar
Polymer({...}) antes de que Polymer esté disponible. Por ello se conserva el límite
de importación del entrypoint; la agrupación ocurre dentro de los documentos
importados. Las dependencias alcanzables por la entrada y por fragmentos perezosos
permanecen en su URL canónica para aprovechar la deduplicación de HTML Imports.
Los ciclos y repetidos dentro de un grupo se deduplican.

Se rebajan las rutas de atributos HTML, CSS url()/@import y assetpath de dom-module
al mover contenido. Los scripts de templates son inertes y no se tratan como
scripts de ejecución. Los fragmentos siguen existiendo como archivos independientes.
Las pruebas sirven el build con HTTP estático y verifican carga perezosa,
registro único de un comportamiento compartido y resolución de recursos.

La agrupación actual copia también los originales: prioriza compatibilidad con
URLs calculadas y no garantiza el mínimo número de archivos o la misma partición
que polymer-bundler. `sources` y `extraDependencies` incorporan recursos que el
grafo estático no puede descubrir.

## Escrituras

Cada build se prepara en una carpeta temporal y solo sustituye una salida válida
cuando termina. Una carpeta existente sin marcador .polymer-modern-build.json
se preserva y requiere seleccionar otra ruta. Se rechazan salidas que se solapan
con entradas o dependencias, y enlaces que llevan fuera del proyecto.

## Evidencia de REA

Se analizó el paquete npm polymer-cli 1.9.11 sin ejecutar su código. El primer
análisis cubrió entrada, CLI, build y serve; el segundo, implementación de build,
test, instalación, generación, lint y analyze. Los JSON conservan los identificadores,
el SHA-256 del inventario, los archivos seleccionados y los límites de cobertura.

- `ev_d3dd0efaf76b9cbb4eda0654bdb1813b93eb29a9674ee5c69dbc4229634e09c8`
- `ev_1c2cd4a40dbaedb9b2cbe6dc78a47baf940f8944329480bb9bf97ad020d449bd`

Son observaciones estáticas parciales; no prueban ejecución ni paridad funcional.
La evidencia de ejecución de la nueva CLI procede de la suite Vitest y Chromium.
No se ha ejecutado el paquete original completo con todas sus dependencias.

## Fuentes primarias

- https://polymer-library.polymer-project.org/1.0/docs/tools/polymer-cli
- https://vite.dev/guide/api-javascript.html
- https://rolldown.rs/guide/getting-started
- https://rolldown.rs/reference/Function.minify
- https://vitest.dev/guide/browser/
