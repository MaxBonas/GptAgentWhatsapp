# Agente Hijo – WhatsApp (demo)

Este repositorio contiene un **microservicio de puente** que conecta la
API de **WhatsApp Cloud** con un **agente** desarrollado en OpenAI
Agent Builder.  Permite recibir mensajes 1:1, transcribir notas de voz
con Whisper, enviar la consulta al agente y responder al usuario.  Además
mantiene un historial en formato Markdown y soporta comandos como
`/resumen`, `/ultimos` y `/buscar`.

## Requisitos

1. **Credenciales**
   - `OPENAI_API_KEY`: clave de OpenAI con acceso a modelos (gpt‑5 y whisper).
   - `WHATSAPP_TOKEN`: token de acceso de tu número en WhatsApp Cloud API.
   - `PHONE_NUMBER_ID`: identificador de tu número empresarial en Cloud API.
   - `VERIFY_TOKEN`: cadena de verificación para el webhook.
2. **Número de prueba** o cuenta WABA en Meta configurada.  Puedes usar
   el *Getting Started* de WhatsApp Cloud API para obtener un número de
   prueba gratuito y enviar mensajes a números verificables.
3. **Node.js >= 18** y `npm`.

## Instalación y ejecución

Clona este repositorio y ejecuta:

```bash
npm install
cp .env.example .env  # crea tu archivo .env con tus credenciales
node bridge.js
```

El archivo `.env.example` proporciona un esqueleto para configurar tus
variables de entorno.  Asegúrate de exponer `PORT` para definir el
puerto del servidor.  Posteriormente, debes exponer tu webhook al
exterior (con servicios como Ngrok, Render o Fly.io) y configurarlo en
el panel de WhatsApp Cloud.

## Endpoints

* **GET `/webhook`** – Verificación del webhook.  WhatsApp envía
  `hub.mode`, `hub.verify_token` y `hub.challenge` para confirmar que
  eres el propietario.  Debes haber configurado `VERIFY_TOKEN` en tu
  `.env`.
* **POST `/webhook`** – Recibe eventos de mensajes.  El puente
  descargará y transcribirá audio si es necesario, normalizará el
  mensaje y lo enviará al agente.  Devuelve la respuesta generada al
  usuario mediante la API de WhatsApp.

El puente también crea una carpeta `logs/` en la que guarda un
fichero `YYYY-MM-DD.md` por conversación y día.  Cada línea incluye la
hora, autor, tipo y contenido, con enlaces a adjuntos.

## Comandos

Los siguientes comandos se reconocen cuando el usuario envía un
mensaje de texto que empieza con `/`:

* **`/resumen`** – Devuelve un resumen de las últimas 10 líneas del
  historial del día actual.
* **`/ultimos N`** – Devuelve las últimas `N` líneas del historial
  completo de la conversación.  Si no se especifica `N`, usa 20.
* **`/buscar <término>`** – Busca un término en el historial y devuelve
  las últimas 20 coincidencias.

## Integración con el Agente

El archivo `bridge.js` incluye la función `callAgent()` que utiliza
`openai.responses.create()` como un *placeholder* para invocar tu
workflow.  Cuando OpenAI publique un endpoint oficial para ejecutar
workflows de Agent Builder, adapta esta función para enviar tu
`workflow_id` y recibir las salidas estructuradas (`reply_text` y
`reply_actions`).

## Próximos pasos

Este proyecto es un punto de partida.  Algunas mejoras
recomendadas:

* **Persistencia de adjuntos:** descargar medios a un almacenamiento
  duradero (Azure Blob, S3, etc.) en lugar de usar la URL efímera.
* **Google Drive o Notion:** en lugar de `logs/`, sincronizar el
  historial con un documento colaborativo mediante sus APIs.
* **File search:** subir los logs a la herramienta File Search de
  OpenAI para que el agente pueda referenciar contextos pasados.

Licencia MIT.