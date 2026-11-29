# Polymer CLI Modern

Migración de Polymer CLI 1.9.11 a Node.js 24+, con **Polymer 1 como requisito**
y navegadores actuales con sus polyfills. Vite sirve los proyectos, Rolldown
procesa JavaScript y Vitest ejecuta las pruebas.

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

## Crear un proyecto Polymer 1

```sh
node src/cli.js init --root /ruta/a/mi-app --name mi-app
node src/cli.js install --root /ruta/a/mi-app --ignore-scripts
node src/cli.js serve --root /ruta/a/mi-app
node src/cli.js build --root /ruta/a/mi-app
node src/cli.js test --root /ruta/a/mi-app
```

`init --type element` genera un elemento reutilizable. Para sus imports relativos,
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

`analyze` conserva el esquema de metadatos original de Polymer. `--format graph`
selecciona el grafo de imports y recursos con parsers actuales. `lint` utiliza
las reglas originales de Polymer, por defecto `polymer-1`; admite `--rules`,
`--input`, `--fix`, `--edits` y `--watch`. Los motores semánticos se ejecutan en
un worker separado, con dependencias antiguas corregidas mediante overrides.

## Diseño y evidencia

- [Arquitectura](docs/architecture.md): decisiones y límites del tratamiento de HTML Imports.
- [Compatibilidad](docs/compatibility.md): opciones disponibles y trabajo pendiente.
- `analysis/`: evidencia estática de REA sobre el paquete publicado original.
- `vendor/`: paquetes originales, con sus licencias conservadas.
- `test/fixtures/polymer1/`: aplicación con Polymer real, comportamientos, bindings,
  eventos, scripts globales, módulos, CSS, imágenes y fragmentos perezosos.

Validación local: **23 pruebas pasan en Node 24.0.0, 24.22.0 y 26.13.0**, con Chromium
en macOS arm64. El detalle está en `analysis/validation.json`.

La versión de Node del servidor no cambia los requisitos del navegador. El objetivo
acordado son navegadores actuales; no se promete compatibilidad con Internet Explorer.
La configuración de CI cubre Node 24/26 en Linux, macOS y Windows; solo las ejecuciones
registradas localmente o por CI constituyen evidencia de compatibilidad.
