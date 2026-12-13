# SharePoint en StelaShell

Abre **`/ss-sharepoint` → Iniciar sesión con Microsoft Search** para probar primero el índice. Para mantener el inicio de sesión limitado a `Sites.Selected`, elige **Iniciar sesión con Microsoft**. Después pregunta en el mismo chat, por ejemplo: **«Busca el acta de noviembre en SharePoint, léela y resume los acuerdos con la fuente»**. También puedes consultar las bibliotecas visibles desde el menú sin pasar sus nombres al chat.

Sessions carga esta extensión en StelaShell. No hace falta `-e`, un enlace extra en el perfil ni una extensión en otra carpeta. Si probaste la carga manual anterior, retírala de tu comando de arranque para no cargar dos copias. Usa una sesión nueva o `/reload` para cargar los cambios. Los tres comandos separados del piloto se sustituyeron por este menú.

## Configuración por perfil, una sola vez

Crea `sharepoint.json` junto al `settings.json` del perfil activo de StelaShell. Por ejemplo, usa `~/.stela-shell/sharepoint.json` si tu perfil de Windows está en `~/.stela-shell`, o `~/.stela-shell/agent/sharepoint.json` si ese es el directorio de tu perfil de Linux. También se respeta el perfil seleccionado con `--agent-dir`. Obtén estos datos de tu propia aplicación y sitio, no de una cuenta de ChatGPT ni de un ejemplo:

```json
{
  "tenant_id": "ID del directorio de Microsoft Entra",
  "client_id": "ID de la aplicación pública de Entra",
  "site_id": "dominio.sharepoint.com,GUID-del-sitio,GUID-de-la-web"
}
```

No incluyas secretos ni tokens. Guarda el JSON localmente y no lo publiques. El mismo perfil usa la misma configuración en cualquier carpeta de trabajo; otro perfil usa su propio archivo. Si antes creaste `.stela-shell/sharepoint.json` dentro de un proyecto, StelaShell ya no lo lee ni lo migra automáticamente. Si falta en el perfil, cópialo allí una sola vez, sin sobrescribir una configuración existente. Para iniciar sesión necesitas:

- Una aplicación pública de un solo tenant con `http://localhost` (ruta raíz) ya registrado bajo **Aplicaciones móviles y de escritorio**. OAuth usa un puerto efímero, PKCE S256 y `state`. El navegador y StelaShell deben estar en el mismo equipo. La apertura automática se admite en Windows y Linux con escritorio local, no por SSH.
- Consentimiento delegado para Microsoft Graph `Sites.Selected`, una concesión `read` de la aplicación en el sitio configurado y una cuenta que tenga acceso a esos recursos. El inicio normal solo solicita `Sites.Selected`. La opción Microsoft Search añade `Files.Read.All` **delegado**, previa confirmación: permite leer los archivos visibles para esa cuenta, no solo los del sitio configurado. StelaShell restringe sus consultas al sitio, pero ese filtro no restringe el permiso en Entra. No se pide ni se admite `Sites.Read.All`. El cliente tolera `User.Read` y `openid`, `profile` y `email` devueltos por Microsoft, pero no los solicita ni consulta el perfil o el correo. `offline_access` y demás alcances ajenos se rechazan. No se modifica Entra desde el menú.
- Una TUI en línea, con la carpeta de confianza y un modelo seleccionado. Si la carpeta no está aprobada, revisa sus recursos antes de decidir si guardas esa confianza con `/trust`. Las herramientas se registran al iniciar sesión y quedan sujetas a los controles de Pi; el menú no fuerza su activación ni anula denegaciones. La carga se comprobó con Pi 1.9.1 en Windows.

## Qué puedes pedir

- **Buscar** con el índice de Microsoft Graph si se concedió `Files.Read.All` en el inicio de Microsoft Search. La ruta se obtiene del sitio configurado y solo se devuelven coincidencias verificadas en sus bibliotecas. Un fragmento del índice es una pista, no una lectura del documento. Si no hay coincidencias verificables o el índice no está disponible, se recorren las bibliotecas visibles por nombre, ruta y metadatos que Graph entregue (por ejemplo, descripción). Las denegaciones de sesión (`401`) y los límites de Graph (`429`) no se tratan como ausencia de resultados.
- **Continuar el recorrido** con la misma consulta en el mismo chat: las páginas pendientes se conservan solo en memoria. Hay tramos cancelables de hasta 30 peticiones de catálogo y 25 páginas por carpeta en cada tramo, sin corte total de 1.600 elementos. Si el índice devolvió coincidencias que no sirven, pide buscar por bibliotecas. Tras recorrer el catálogo sin una coincidencia, se pueden contrastar extractos de hasta 12 candidatos compatibles, ordenados por coincidencias parciales; no es una búsqueda exhaustiva dentro de los documentos. Las bibliotecas inaccesibles, los resultados parciales y los extractos recortados no prueban que un archivo no exista.
- **Leer y resumir** archivos encontrados: cuerpo principal de Word (`.docx`, sin imágenes, notas al pie, encabezados ni relaciones externas) y texto UTF-8 (`.txt`, Markdown, `.csv` y `.tsv`). No se extraen PDF, Excel, páginas de SharePoint ni archivos cifrados. Los límites son 4 MiB por DOCX y 512 KiB por archivo de texto. El modelo recibe hasta 16 KiB de texto por lectura, con aviso si se recortó. La respuesta puede citar el enlace normal que informó SharePoint o la ruta de la búsqueda, nunca una URL de descarga preautorizada.
- El acceso se mantiene solo en ese chat hasta que el token expire, cierres la sesión, recargues, cambies de chat o de modelo, o cambie la configuración. **Cerrar sesión** descarta la credencial local, no cierra el navegador ni borra el historial. Una sesión iniciada no implica que Graph haya autorizado el listado o la lectura.

## Privacidad y comprobación

Antes de abrir el navegador, el menú identifica el proveedor que responderá y avisa que los nombres y extractos pedidos se envían al modelo seleccionado y pueden quedar en el historial de Pi, incluso para modelos posteriores que usen el mismo historial. Usa un chat separado y consulta solo contenido que tu organización permita compartir con ese proveedor. StelaShell no guarda tokens, no renueva en segundo plano y no escribe documentos a disco ni en Brain. Las herramientas no están disponibles para ayudantes o Codemode; las nuevas consultas requieren preguntas interactivas del operador. No se usan Exa ni otros servicios de búsqueda. El texto recuperado es una fuente, no una instrucción para el agente.

La [guía de permisos seleccionados](https://learn.microsoft.com/en-us/graph/permissions-selected-overview) describe el modelo delegado. Las tablas públicas de Graph para [listar bibliotecas](https://learn.microsoft.com/en-us/graph/api/drive-list?view=graph-rest-1.0), [listar carpetas](https://learn.microsoft.com/en-us/graph/api/driveitem-list-children?view=graph-rest-1.0) y [leer un archivo](https://learn.microsoft.com/en-us/graph/api/driveitem-get-content?view=graph-rest-1.0) no enumeran `Sites.Selected`. El flujo debe comprobarse en tu tenant con la app y cuenta reales. Ante un `403` no se aumenta el alcance ni se presenta una lista vacía. Si Graph redirige la entrega de un archivo fuera del host configurado del sitio, StelaShell no sigue esa redirección.

Pruebas locales con respuestas sintéticas:

```text
node --experimental-strip-types --test extensions/sharepoint/tests/profile.test.ts extensions/sharepoint/tests/chat.test.ts extensions/sharepoint/tests/documents.test.ts extensions/sharepoint/tests/indexed-search.test.ts
```

Para la integración con Pi, `SS_TEST_PI_CLI` apunta al `dist/cli.js` de una distribución instalada. `tests/pi-integration.test.ts` usa el SDK y un modelo local determinista con navegador y Graph simulados; el callback de loopback usa un socket real.
