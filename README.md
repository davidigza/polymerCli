# Polymer CLI Modern

CLI para construir y probar aplicaciones **Polymer 1 y 2** con Node.js 24+ y navegadores actuales. Vite sirve los proyectos, Rolldown procesa JavaScript y Vitest ejecuta las pruebas. Cada aplicación suministra su runtime Polymer y sus polyfills. El paquete de la CLI distribuye la herramienta y sus adaptadores.

La implementación ya ejecuta el recorrido init → install → serve → build → test.
Todavía no es una sustitución con paridad completa de todas las opciones de la
CLI original: consulta [la matriz de compatibilidad](docs/compatibility.md).

## Empezar

```sh
npm ci --no-audit
npm run test:install-browser
npm test
```

Probar la aplicación incluida con Polymer 1.11.3 y Web Components 0.7.24 reales:

```sh
npm start -- serve --root test/fixtures/polymer1
npm start -- build --root test/fixtures/polymer1
npm start -- test --root test/fixtures/polymer1
npm start -- analyze --root test/fixtures/polymer1 --json
npm start -- analyze --root test/fixtures/polymer1 --format graph --json
npm start -- lint --root test/fixtures/polymer1 --json
```

El servidor escucha por defecto en `http://127.0.0.1:8081`. El build crea
`build/unbundled/` y `build/bundled/` en el proyecto de prueba. La salida funciona
servida como archivos estáticos, sin Vite en producción.

## Crear un proyecto Polymer 1 o 2

```sh
node src/cli.js init --root /ruta/a/mi-app --name mi-app
node src/cli.js install --root /ruta/a/mi-app --ignore-scripts
node src/cli.js serve --root /ruta/a/mi-app
node src/cli.js build --root /ruta/a/mi-app
node src/cli.js test --root /ruta/a/mi-app
```

Usa `init --polymer-version 2` o `init polymer-2-application` para generar una aplicación Polymer 2. `init --type element` genera un elemento reutilizable. Para sus imports relativos,
abre `/components/mi-elemento/`, ruta que se muestra al arrancar el servidor.
`install` requiere Git y descarga las dependencias declaradas; `--dry-run` muestra
el plan. Si el proyecto declara tanto Bower como npm, instala ambos.

Los comandos se llaman `polymer` y `polymer-modern` cuando este paquete se instala
como herramienta local. No se ha reemplazado ninguna instalación global.

## Pruebas existentes y nuevas

`polymer test` descubre `test/**/*_test.html` y specs `*.test.*`/`*.spec.*`. Las
suites HTML se ejecutan mediante un adaptador WCT/Mocha en Chromium, controlado
por Vitest. No necesitan instalar Selenium ni el servidor antiguo de WCT.

Para pruebas nuevas en navegador:

```sh
node src/cli.js test --root /ruta/al/proyecto --browser chromium
```

El helper `polymer-cli-modern/browser` exporta `createPolymerFrame('/index.html')`:
carga Polymer en un iframe y evita que sus polyfills modifiquen el runner.
También puede importarse por su ruta absoluta durante el desarrollo local.
`--config-file vitest.config.js` permite aportar una configuración Vitest.
`--watch` conserva el runner; `--html 'test/index.html'` selecciona una suite HTML.

Configuración de suites en `polymer.json`:

```json
{ "test": { "html": ["test/**/*_test.html"] } }
```

## Análisis y lint

`analyze` emite metadatos de componentes Polymer 1 y 2 con el identificador de
esquema 1.0.0. `--format graph` incluye los imports y recursos. El analizador
propio usa Babel y parse5. `lint` cubre bindings a propiedades desconocidas,
elementos sin definición, delimitadores, nombres, orden de registro, ortografía de
`behaviors` y traslado de estilos al template. Para Polymer 2 también comprueba
los atributos del `dom-module`. `--fix` aplica los
cambios disponibles y vuelve a validar el archivo.

## Migrar un componente a Lit

```sh
polymer migrar src/mi-elemento.html --dry-run
polymer migrar src/mi-elemento.html --style css
polymer migrar src/mi-elemento.html --style scss --output src/mi-elemento.lit.js
```

El comando conserva el nombre del elemento y genera un módulo importable con
propiedades reactivas, estilos, bindings de lectura con llamadas sencillas, eventos DOM y métodos.
También admite bindings bidireccionales explícitos con `::input` o `::change` en
controles nativos, `dom-if` y `dom-repeat` sin filtros ni ordenación.
Admite registros Polymer 1 y clases Polymer 2 con una plantilla estática.
Incorpora `lit` como dependencia de la aplicación que importará el nuevo módulo.
Sustituye allí el HTML Import original por un import del módulo generado para
registrar el elemento una sola vez.

| Flag | Salida para un componente con estilos |
| --- | --- |
| `--style inline` (predeterminado) | Estilos dentro del módulo Lit |
| `--style css` | Módulo Lit y hoja `.lit.css` |
| `--style scss` | Módulo Lit y hoja `.lit.scss`. Instala `sass` o `sass-embedded` en el proyecto para servir y compilar |

Vite y el build de la CLI cargan la hoja externa dentro del Shadow DOM. El migrador
combina módulos de estilo declarados en el componente o importados desde HTML de
solo estilos, mantiene las URLs locales al mover el archivo y convierte la
proyección simple con `<content>` a `<slot>`. La vista previa incluye el código
de la hoja y el del módulo.

Con `restamp`, el condicional vuelve a crear los nodos cuando se muestra. Sin
`restamp`, conserva los nodos conectados y el estado de sus controles una vez
mostrados por primera vez. En una lista, añade `data-lit-key="id"` al
`dom-repeat` para conservar el estado de cada fila al reordenar. La ruta de
propiedad que elijas debe devolver una clave única y estable para cada ítem.

La CLI informa qué requiere trabajo manual, por ejemplo behaviors, mixins,
observadores, bindings bidireccionales de componentes personalizados, selectores
complejos de proyección, `@apply`, imports de otros componentes y opciones
avanzadas de `dom-repeat`. `--dry-run --json` devuelve un informe con archivo,
línea, columna y explicación de cada bloqueo detectado. Si hay bloqueos, el
comando termina con código 1 y conserva el informe JSON para automatización.
Cuando la vista previa es viable, devuelve el código propuesto. La escritura usa
archivos nuevos y falla si la ruta ya existe.

## Diseño y evidencia

- [Arquitectura](docs/architecture.md): decisiones y límites del tratamiento de HTML Imports.
- [Compatibilidad](docs/compatibility.md): opciones disponibles y trabajo pendiente.
- `analysis/`: evidencia estática de REA sobre el paquete publicado original.
- `vendor/`: paquetes originales, con sus licencias conservadas.
- `test/fixtures/polymer1/`: aplicación con Polymer real, comportamientos, bindings,
  eventos, scripts globales, módulos, CSS, imágenes y fragmentos perezosos.

El registro histórico de validación está en `analysis/validation.json`. La suite actual añade pruebas de generación y migración para Polymer 2 y de conversión a Lit.

La versión de Node del servidor no cambia los requisitos del navegador. El objetivo
acordado son navegadores actuales; no se promete compatibilidad con Internet Explorer.
La configuración de CI cubre Node 24/26 en Linux, macOS y Windows; solo las ejecuciones
registradas localmente o por CI constituyen evidencia de compatibilidad.
