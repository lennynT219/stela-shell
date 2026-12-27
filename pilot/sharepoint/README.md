# Stela · chat web de SharePoint

Piloto local para una persona y una conversación. No es un servicio para compartir, ni una instalación de StelaShell Desktop.

Desde la raíz de StelaShell, con las dependencias del proyecto ya instaladas:

```sh
node pilot/sharepoint/server.mjs
```

1. Abre en el mismo equipo el enlace privado que imprime la terminal. Incluye una clave de un solo uso: no lo compartas. No cierres la terminal mientras conversas.
2. Escribe tu pregunta y pulsa Intro. Mayús+Intro inserta otra línea. El primer envío abre el diálogo de conexión; también puedes usar **Conectar**. Elige Microsoft Search para buscar por contenido o Microsoft para limitarte al catálogo. Revisa el sitio, los permisos y el modelo antes de aceptar. Termina el inicio de sesión en Microsoft y vuelve al chat. Si cancelas, el borrador queda en el editor.
3. Ejemplo: «Busca el procedimiento de compras y resume los requisitos citando el documento y sus páginas». Espera la respuesta antes de preguntar de nuevo. No hay reenvíos automáticos de la web.
4. Para terminar usa **× → Cerrar chat** o `Ctrl+C` en la terminal. Cerrar solo la pestaña no detiene Pi. Recargar no reconstruye los mensajes visibles; el proceso mantiene su contexto hasta salir. Si pierdes la pestaña o interrumpes una autorización, detén y vuelve a iniciar el piloto. No se cierra la sesión del navegador en Microsoft.

## Requisitos y límites

- Probado con Node 26.13 y Pi 1.10.0. Se busca el CLI administrado en `~/.pi/agent/install/`; para otra instalación define `SS_PI_CLI` con la ruta absoluta al `dist/cli.js` de Pi. No es un `.cmd` ni un alias de terminal.
- El perfil es `PI_CODING_AGENT_DIR` o, si falta, `~/.stela-shell` en Windows y `~/.stela-shell/agent` en Linux. Se necesita el [sharepoint.json del perfil](../../extensions/sharepoint/README.md), un modelo ya configurado y autenticado en Pi y un navegador local. `SS_PI_MODEL` permite elegir `proveedor/modelo` al arrancar. No se reutiliza la conexión Microsoft de otra sesión ni se cambian los permisos de Entra. Los extractos llegan al proveedor del modelo; no uses información que no puedas compartir con él.
- La web solo escucha en `127.0.0.1` en un puerto aleatorio. El enlace se canjea por una clave local en `sessionStorage`, no por la credencial Microsoft. No publiques el puerto ni lo expongas mediante un proxy. No hay cuentas web ni aislamiento frente a otros programas locales. Usa un perfil y un equipo de confianza.
- `POST /api` acepta JSON de la propia interfaz, por ejemplo `{"action":"ask","message":"Busca el informe"}`. La respuesta final contiene `answer` y `sources` o un error. Los enlaces solo se activan para URL de cita devueltas por el conector en esa consulta. No es una pasarela para comandos RPC arbitrarios. El proceso Node envía objetos JSON terminados en LF a `pi --mode rpc --no-session` y recibe los eventos del mismo proceso. Los diálogos `select` y `confirm` requieren acciones del usuario; una respuesta `started` no es la respuesta del modelo. Se espera `agent_settled` y solo se muestra el texto final, sin razonamiento, registros ni resultados de herramientas en bruto.
- La entrada explícita `entry.ts` es para el hijo RPC del piloto. Se desactivan el descubrimiento de extensiones, MCP, herramientas integradas, recursos de contexto, plantillas, temas y habilidades. No se fuerza la confianza del directorio. Solo se admiten búsqueda y lectura, con los límites, referencias temporales y verificación del conector. Una autorización por pregunta; no se renuevan credenciales. El RPC normal de Sessions sigue sin dar acceso a SharePoint. No se guardan transcripciones en el servidor ni se crean archivos de sesión de Pi. Esto no controla la retención del proveedor ni el historial del navegador.

## Prueba aislada

```sh
node --test pilot/sharepoint/tests/chat.test.mjs
```

Usa Pi real con un perfil temporal, un proveedor determinista y un transporte de Graph simulado. `SS_TEST_PI_CLI` permite indicar el CLI de prueba. No realiza el inicio real de Microsoft ni una consulta institucional.
