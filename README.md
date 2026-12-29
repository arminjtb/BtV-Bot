# BtV-Bot

Bot de Discord del club BtV: registro de inmersión con NihongoTracker, rankings, eventos de personajes, votaciones, bookmarks, avisos de Steam wishlist, TorBox, AniList y capturas/highlights de KOReader.

## Requisitos

- Node.js **22.24+** (el `package.json` exige `>=22.7`).
- MongoDB accesible mediante `MONGODB_URI`.
- Opcional para el quiz con imagen: Python 3 + Pillow.
- Opcional para KOReader: exponer el puerto `3939` por LAN/Tailscale.

## Instalación local

```bash
npm ci
cp .env.template .env
chmod 600 .env
# Edita .env con tus tokens y configuración (nunca lo subas a git)
npm test
node deployCommands.js   # registra/actualiza los slash commands en Discord
npm start                # o ./start.sh (deployCommands + bot)
```

> No ejecutes el bot localmente con el `.env` de producción mientras ya hay una instancia corriendo: habría doble conexión a Discord/Mongo y pollers duplicados.

## Variables de entorno

Todas están documentadas en `.env.template`:

- **Discord/Mongo**: `BOT_TOKEN`, `CLIENT_ID`, `MONGODB_URI`, `OWNER_ID`.
- **NihongoTracker**: `API_BASE`, `NIHONGO_CLUB_ID`, `NIHONGO_CLUB_URL`, zonas horarias, timeouts HTTP.
- **Canales/roles**: eventos de personajes, espejo de logs, quiz, Red Hanny y canal de pruebas (si se omiten se usan los defaults del código).
- **Umaru**: `OWNER_ID`, frecuencia/cooldown de recordatorios, canal de entrada, rol de acceso y rol feo.
- **Duelos**: canales permitidos (`DUEL_CHANNEL_IDS`; por defecto solo `1499999880897364150`), duración del reto, parámetros de Elo y `DUEL_MAX_PLAYERS` (2-4).
- **KOReader**: `KOREADER_HOST`, `KOREADER_PORT`, `KOREADER_NOVEL_CHANNEL_ID`, `KOREADER_MANGA_CHANNEL_ID`.
- **Integraciones**: Steam (`STEAM_API_KEY`, país, intervalo, umbral), bookmarks (`BOOKMARK_EMOJI`), TorBox, AniList y Jiten.

Los secretos viven solo en `.env` (permisos `600`). `.env.template` no contiene valores reales.

## Datos y migraciones

- Colección compartida: `nihongotracker.btv`, discriminada por `kind` y `_id` canónicos.
- Al arrancar, `index.js` migra vínculos legacy de NihongoTracker al documento `link:<discordId>`, crea/actualiza los índices de Mongo (`lib/indexes.js`) y carga los feature toggles (`/eventos`).
- El estado del poller de `/voting` se guarda en Mongo y se reanuda automáticamente al reiniciar.
- Haz respaldos periódicos de MongoDB antes de actualizar el bot.

## Comandos y features destacadas

- `/link`, `/log`, `/borrar-log`, `/ranking`, `/media`, `/voting`, `/readathon`.
- `/updates` (solo owner): publica en el canal actual el mensaje de novedades guardado en `data/updates.md` (sin mencionar a nadie). Para una nueva actualización solo se edita ese archivo; si el texto crece, se divide automáticamente en bloques de hasta 2000 caracteres.
- `/cumpleanos poner|ver|borrar|no-me-interesa`: registra el día y mes del cumpleaños (sin año) en Mongo (`cumple:<userId>`), lo consulta/borra o desactiva para siempre los recordatorios (`declined`).
- **Umaru en situaciones normales**: en el primer mensaje del día de un festivo (lista en `data/umaruHolidays.json`) o del cumpleaños de un miembro, Umaru responde al mensaje con una frase dedicada según su rol Hanny (10 frases por tono y festivo, más tono especial `owner` con お兄ちゃん; archivos `data/umaruHolidayPhrases.json`, `data/umaruBirthdayPhrases.json` y `data/umaruSocialPhrases.json`, 3850 frases en total entre las tres). El día festivo va desde que empieza en Japón hasta que termina en México (ventana amplia con `JAPAN_TIME_ZONE`/`MEXICO_TIME_ZONE`), y se registra una sola felicitación por miembro y festivo/cumpleaño. A quien no tiene cumpleaños registrado (ni respondió `no-me-interesa`) se le recuerda tras un número aleatorio de mensajes, con probabilidad 1/5 el primer aviso, 1/10 el segundo, luego 1/15 y 1/20.
- **Avatar y ánimo de Umaru por horario/rango** (`events/umaruAvatar.js`, `lib/umaruAvatar.js`): usa avatar por servidor (`members.editMe`) con imágenes en `assets/umaru_avatars/` (carpetas: uniforme, chibi casa, amor owner, asustada rango alto, respetuosa, navidad, halloween, dormida, comiendo, enojada, triste, jugando, cumpleaños y neutral). Horario por defecto en `America/Mexico_City` (`UMARU_AVATAR_TIME_ZONE`): escuela lun–vie 07:00–14:30, casa el resto, comiendo 12:30–13:30 y 19:00–20:00, dormida 23:30–06:00; temporadas navidad (1 dic–6 ene), halloween (15 oct–2 nov) y cumpleaños de Umaru (24 sep). Overrides por interacción: owner → `love` 30 min; alguien que habla directo a Umaru (mención/reply/DM/nombre) según rango Hanny (btv7+ → `scared_high`, btv5–6 → `respectful`, btv4 → `neutral`, bajos → `angry`) y contenido (`sad`, `angry`, `eating`, `gaming`, `birthday`); otro usuario reemplaza el override del owner. Elige imagen aleatoria sin repetir hasta agotar la bolsa de la categoría, tiene cooldown mínimo entre cambios (15s por defecto), persiste estado/bolsa/override en Mongo (`umaru-avatar-state`) y revisa cada 60s (`UMARU_AVATAR_TICK_MS`).
- **Situaciones sociales de Umaru** (`events/umaruNormal.js`, `lib/umaruSocial.js`): responde a menciones/replies con cooldown de 10 min; saluda al volver tras `UMARU_RETURN_DAYS` días de ausencia (por defecto 7) con frases que incluyen los días y referencias a Undertale/Sans; felicita el aniversario en el servidor; saluda una vez al día con una sola tirada de probabilidad (15%: mañana/tarde/noche, fin de semana con reserva global de un miembro al día, jueves); elogia japonés o inglés una vez al día por miembro (12%); comenta la madrugada (1:00–5:59) con probabilidad baja (15%) y una vez por noche; reacciona a palabras clave emocionales (`reactTired`, `reactThanks`, `reactCheer`, `reactPraise`, `reactLaugh`, `reactGreeting`) con 15% y cooldown de 30 min. Para evitar spam hay cooldown espontáneo de 2 min por canal y 10 min por usuario. El tono `owner` es el único cariñoso (大好き, お兄ちゃん); el resto de roles son neutrales/respetuosos según su tema. Salta bots, DMs, canal de admins y canales de quiz.
- `/hora poner|ver|borrar`: guarda el desfase horario local del miembro (a partir de la hora/minuto actuales que indique) en Mongo (`hora:<userId>`); sin configurar se usa `MEXICO_TIME_ZONE` como referencia.
- `/recordatorio crear que:... cuando:... [canal]`, `/recordatorio lista` y `/recordatorio cancelar id:...` (`lib/reminders.js`, `commands/slash/recordatorio.js`, poller `events/reminderPoller.js` cada 15 s): guarda recordatorios en Mongo (`recordatorio:<id>`, kind `recordatorio`, hasta 25 pendientes por usuario, mínimo 10 s, máximo 5 años) y al llegar la hora envía una **mención** (`<@id> ⏰ ¡Tienes un recordatorio!`) + **embed** dorado `#d9a23b` con título `⏰ ¡Recordatorio!`, la nota en cita (`> 📌 ...`), footer `BtV · Recordatorios` y timestamp; sin ID ni fecha de creación (esos van solo en la confirmación privada al crear) al canal elegido (por defecto el actual). `cuando` es flexible y se interpreta en `MEXICO_TIME_ZONE`: relativos (`30m`, `3h`, `1d`, `1w`, `1d 12h`, `2h30m`, `en 2 horas`, `1 hora y 30 minutos`, `media hora`, `un dia`, `2 semanas`, `1 mes`), fechas (`25/12`, `25/12/26`, `25/12/2026`, `2026-12-31`, con hora opcional `18:30` o `a las 6 pm`; sin hora usa 09:00; sin año si ya pasó usa el siguiente), palabras (`hoy`, `mañana`, `pasado mañana` + hora opcional) y hora suelta (`18:30` = hoy o mañana). `cancelar` tiene autocompletado con los pendientes.
- **Palabras falladas (`/fallos`)**: `lib/wordFails.js` + `commands/slash/fallos.js` + `events/fallos.js`. Registra por usuario y palabra (agrupada por palabra + lectura principal) cuántas veces falló en quizzes/duelos (`word-fail:<userId>:<hash>`, kind `wordFail`, contadores `wrongCount` y `missedCount`): en modos individuales suman fallos escritos y «sin respuesta»; en duelos solo fallos escritos (los «sin respuesta» se muestran en el reporte de esa partida pero no engordan el histórico). El contador es acumulado y nunca baja. Al terminar un quiz oficial, quiz libre, práctica o duelo (tarjeta de cada jugador) se guarda un reporte de partida (`fallo-report:<token>`, kind `quizMistakeReport`, TTL 30 días en `expiresAt`) y, si hubo fallos, el mensaje final lleva el botón **📬 Fallos al DM** (solo lo puede pulsar el dueño; los demás reciben efímero «no es tuyo»). Al pulsarlo manda un DM con mención + embed dorado `#d9a23b` con las secciones «Fallaste» y «Sin respuesta», cada palabra con `palabra（lectura） — significado · fallada N veces` (total histórico), y botón `📄 Exportar .txt + .tsv`; si el usuario tiene los DM cerrados se muestra la misma lista en efímero. Exportación: `fallos.txt` legible (`思う（おもう） — to think / to consider · 3 fallos`) y `fallos-anki.tsv` de 4 columnas separadas por tabuladores (palabra, lectura, significado, veces fallada) listo para Anki/Jiten. Comando `/fallos`: `ranking` (embed público con top 15 palabras más falladas del servidor, total y nº de personas distintas, botones ◀ ▶, anónimo), `mias` (lista personal efímera con botón de exportar), `de @miembro` (lista de otra persona, efímero), `borrar` (botón de confirmación que borra el historial del usuario). Índices `word_fail_by_user` y `word_fail_by_word`.
- `/eventos`: activa o pausa `logs` y `personajes` sin reiniciar. Por defecto `logs` está activo y `personajes` desactivado.
- `/nt-api`: activa o desactiva todo lo que usa la API de NihongoTracker. Apagado por defecto en instalaciones nuevas; el estado se guarda en Mongo y se recuerda entre reinicios.
- `/steam vincular|umbral|estado|probar|desvincular`: wishlist con DM cuando hay descuento; poller persistente en Mongo.
- `/bookmarks listar|eliminar`: guarda mensajes reaccionando con `BOOKMARK_EMOJI` y los reenvía por DM.
- **Canal TorBox** (`TORBOX_CHANNEL_ID`, `events/torboxUpload.js`, `lib/torbox.js`, `lib/torboxIntro.js`): descargas en la nube con link directo. Acepta magnets, links de hosters y archivos `.torrent` adjuntos (hasta 10 elementos por mensaje; también lee los links del mensaje respondido si contestas con «descarga esto»), valida los hosts contra la lista de TorBox con caché de 24 h (`GET /webdl/hosters`) y avisa con enlace a https://torbox.app/hosters si el host no está permitido. Publica y fija automáticamente un mensaje de bienvenida (se guarda en Mongo `torbox:intro` con versión, se edita solo si cambia el diseño y se repone si lo borran) con un **aviso grande en rojo**: «NO DESCARGAR TORRENTS DE TRACKERS PRIVADOS (como Avistaz o AnimeBytes)», y actualiza el topic del canal. Los jobs se procesan en **cola** (uno a la vez) y las tarjetas muestran el estado real (en cola, descargando/procesando, esperando link, error). Los errores HTTP de TorBox se leen del cuerpo (`error`, `detail`, `Retry-After`): `ACTIVE_LIMIT`, `RATE_LIMIT_EXCEEDED`, `DOWNLOAD_LIMIT_REACHED` (límite diario por hoster, se reinicia en 24 h), `COOLDOWN_LIMIT` y 5xx/timeout se **reintentan solos con backoff**; los permanentes muestran el motivo real con botón **🔁 Reintentar** (dueño/mods). Al terminar, la tarjeta final trae el link y botón **🔗 Nuevo link** (regenera el link en efímero; los links de TorBox duran 3 h para empezar la descarga); si el link falla se reintenta con backoff hasta 24 h. Las descargas activas muestran progreso/velocidad/ETA con botón **🛑 Cancelar**.
- `/koreader conectar|regenerar`: token para el plugin `send2discord.koplugin`.
- `/duelo retar|ranking|estado|cancelar`: duelos de **2 a 4 jugadores** (`rival`, `rival2`, `rival3`) con **quiz nativo** de Umaru (`lib/quizBank.js`, `lib/nativeQuiz.js`, `events/nativeQuizAnswers.js`, `events/generate_question_card.py`). Ya no hay que escribir `k!quiz`: al aceptar todos, el bot inicia el quiz automáticamente. Cada pregunta es una imagen con la palabra y un **marcador en las esquinas** (1–4 jugadores: nombre, puntos `x/meta` y líder); el marcador de texto muestra `x/20 pts` y la meta del duelo; se responde en el canal con hiragana, katakana o romaji (variantes del CSV válidas). Para evitar spam, el bot borra los mensajes de respuesta y la pregunta anterior, reposteando la nueva abajo; el mensaje muestra en directo quién acierta/falla y al cerrar la ronda (por acierto o por tiempo agotado) reemplaza la imagen por una tarjeta de respuesta con la lectura en lugar de la palabra, en **verde** si alguien acertó o **rojo** si nadie acertó, antes de pasar a la siguiente pregunta. Reglas: **20 puntos** para ganar en duelos, 8s por pregunta, 2s de gracia para que otros también sumen si aciertan, se puede fallar y reintentar mientras una respuesta sea correcta, y tras cada ronda se muestra la respuesta correcta durante ~2s. **Muerte súbita** si hay empate en la cima (el tiempo baja 1s por ronda hasta 3s; responder mal elimina; se juega hasta que alguien gane). En duelos casuales también se anuncia al ganador y se envían sus tarjetas de resultado, pero sin Elo ni ranking. `/duelo cancelar` o el botón Cancelar detiene el quiz y anula el duelo. `modo:ranked` actualiza Elo (base 1000, K 32/40) y juega a 20 puntos; `modo:casual` no cuenta y permite elegir `preguntas:3-30` (aciertos para ganar, por defecto 20). Elo multijugador: `S` = promedio de resultados contra cada rival, `E` = promedio esperado, `Δ = K·(S−E)`. Al terminar un duelo se envía una tarjeta PNG por cada participante (en duelo de 3–4 sale el top completo ordenado por puesto, con etiqueta `1.º PUESTO`, `2.º PUESTO`…; en ranked con Elo antes/después, cambio de Elo, puesto actual y movimiento de posición `+`/`-`/`NUEVO`; en casual sin Elo), en mensajes separados, generadas por `events/generate_duel_result_card.py`. Los decks viven en `data/quiz/btv1.json`…`btv9.json` (importados de los CSV de Kotoba/Kansai y limpiados con `scripts/rebuildQuizData.py`: lecturas principales desde Jitendex —solo formas prioritarias, sin lecturas raras— y significados en inglés limpios sin notas japonesas ni `content / tag`; para los 39 términos fuera de Jitendex usa `scripts/quizFallbackCache.json` de Jisho). El listener legacy de reportes de Kotoba sigue como respaldo (`events/quizHandler.js`). Ranking en `/duelo ranking`.
- `/quiz iniciar [nivel] [preguntas] [fallos] [tiempo] | cancelar`: quiz individual nativo de Hanny (btv1 por defecto) en los canales de quiz, con **50 aciertos** para aprobar y los mismos límites de fallos (btv1: 5, btv2–6: 10, btv7–9: 5); al aprobar entrega roles, completa promesa y anuncios como antes. El botón **Hacer quiz ahora** del onboarding inicia directo el quiz de `btv1`. Si se cancela con `/quiz cancelar` se anuncia como **Quiz cancelado**: en el quiz oficial manda la tarjeta de fallo con el texto `QUIZ CANCELADO` / `中止` y la puntuación (`X/50`) y, en el quiz libre, un resumen cancelado con aciertos/fallos/precisión; en ambos se registran los fallos de la partida y, si hubo, se añade el botón **Fallos al DM** (mismo reporte y contador histórico que al fallar). Si se pasan argumentos personalizados (`preguntas` 1–50, `fallos` 0–50 o `tiempo` 2–30 s), se inicia un **quiz libre** (no da rol ni toca promesa/Elo; `fallos:0` u omitido = sin límite, `preguntas` por defecto 10, `tiempo` 8 s) y se permite a cualquier miembro aunque ya tenga el rol.
- **Umaru / promesa del quiz**: al entrar un miembro nuevo, el bot publica en `QUIZ_ENTRY_CHANNEL_ID` dos botones: "Hacer quiz ahora" y "Lo haré después". Si pospone el quiz recibe acceso provisional (`ハニー`) y un rol feo temporal (`QUIZ_PROMISE_ROLE_ID` o `FE@ SIN QUIZ`); Umaru le recuerda la promesa a los `UMARU_QUIZ_NAG_STAGES` mensajes (por defecto 50, 100 y 150; cada aviso más enfadado) y desde el 150 sigue insistiendo cada `UMARU_QUIZ_NAG_REPEAT_EVERY` mensajes (300, 450, ...) hasta que aprueba `btv1`. Las frases viven en `data/umaruPhrases.json` (2240 frases en total, 224 por cada uno de los 10 niveles/tonos, con temas propios: ハニー = novato dulce, グリーン = brote/naturaleza, ブルー = calma/agua, レッド = pasión/fuego, ブラック = oscuridad, 凶悪 = matón, スーパー = héroe, ゴールデン = luz/brillo dorado, ハニーキング = rey/陛下/玉座, sin rol = novato) y no se repiten hasta agotar la bolsa; al owner (`OWNER_ID`) se le llama siempre `お兄ちゃん`.
- **`/suspender miembro [motivo] [time]` (admin)**: deja a un miembro fuera del club: le quita **todos** sus roles Hanny (incluido `ハニー`, que es el rol de acceso) y le deja solo `FE@ SIN QUIZ`; guarda en Mongo una promesa forzada (`source:"admin"`, `forcedBy`, `reason`, `previousRoleIds`, `suspendedUntil`), publica en el canal del quiz un aviso con los botones **Hacer quiz ahora** y **Lo haré después** (el miembro vuelve a ver ese canal al perder `ハニー`) y debe aprobar `btv1` para volver; al hacerlo se le quita `FE@ SIN QUIZ`, se le da `ハニー` y, además de la bienvenida, Umaru deja abajo una frase de redención (`quizRedeem`, 10 frases por tono). Sin `time` el botón **Lo haré después** queda bloqueado (solo se vuelve aprobando el quiz). Con `time` (ej. `30m`, `1h`, `1d`, `1w`, `1d 12h`, máx. 365 días) ese botón se desbloquea al cumplirse la fecha (`lateEntryGate`): antes de esa fecha solo se entra aprobando el quiz; al vencer, pulsar **Lo haré después** da acceso provisional (`ハニー` + `FE@ SIN QUIZ`) sin recuperar los roles anteriores y sin cerrar la promesa (el quiz sigue pendiente).
  - **Importante**: el rol del bot debe estar por encima de `ハニー` (btv1) y del rol feo para poder asignarlos. Si el bot no puede crear/asignar el rol feo, configura `QUIZ_PROMISE_ROLE_ID` y revisa la jerarquía de roles.
- `/nt-api`: interruptor en memoria para llamadas a la API de NihongoTracker (apagado por defecto al reiniciar).

- **Significado en el quiz**: al revelar la respuesta en duelos o quiz individual se muestra también el `Comment` del CSV (significado/traducción) durante la pausa de ~2.2s.
- `/practicar nivel:<btv1..btv9> preguntas:<1-50> [cancelar]`: modo práctica con el motor nativo (por defecto 10 aciertos); no da roles, no afecta Elo/promesas y no tiene límite de fallos; al terminar muestra aciertos/fallos/precisión. También funciona en hilos del canal de quiz.
- `/comparar miembro rival`: tarjeta PNG cara a cara (`events/generate_compare_card.py`, `lib/compare.js`, `lib/compareCard.js`, 1200×880) con los dos perfiles (avatar, rol, Elo, puesto), **marcador de enfrentamientos directos** (victorias de cada uno, empates, barra dividida y desglose ranked/casual), tabla comparativa (Elo, puesto, récord V–D–E, winrate, racha y pico de Elo, marcando al líder de cada métrica), racha cara a cara, mayor paliza y los últimos 3 enfrentamientos con fecha, modo, deck y marcador; incluye duelos de 3–4 jugadores. Si nunca se han enfrentado lo indica. Fallback a embed. Ejemplo en `/home/armin/Downloads/comparar-ejemplo.png`.
- `/perfil [miembro]`: tarjeta PNG Hanny (`events/generate_profile_card.py`, `lib/profileCard.js`) con avatar, rol y progreso de niveles (9 hexágonos), siguiente nivel, Elo/puesto/récord de duelos, racha, winrate, cumpleaños y fecha de ingreso; fallback a embed. Muestra de ejemplo en `/home/armin/Downloads/perfil-hanny-ejemplo.png`.
- `/ayuda`: guía interactiva ephemeral con botones para Roles y quizzes, Duelos, Inmersión, Social y lista de Comandos (`commands/slash/ayuda.js`, botones `ayuda:*` en `events/interactionCreate.js`).
- `/logros [miembro]`: 24 medallas Hanny (8 categorías × bronce/plata/oro) con tarjeta PNG de lista (`events/generate_achievement_card.py`, `lib/achievements.js`, `lib/achievementCard.js`, arte oficial en `assets/logros/`), contadores en Mongo (`logro:<id>`, kind `achievement`) y anuncio público en el canal de felicitaciones al desbloquear. Categorías: mensajes escritos, tiempo en VC (`GuildVoiceStates` + `events/voiceStateUpdate.js`), duelos jugados, duelos ganados, preguntas correctas, velocidad (acierto ≤3s), racha de victorias y constancia (días activos seguidos, hora de México).

## KOReader

Con el bot corriendo, el servidor escucha en `KOREADER_HOST:KOREADER_PORT`:

- `POST /koreader/highlight` (texto máximo 1800 caracteres).
- `POST /koreader/screenshot` (imagen base64 PNG/JPEG/GIF/WebP, máximo 8 MB).
- El token puede ir en el body (`token`) o en el header `x-koreader-token`.
- Límite: 30 peticiones/minuto por IP; errores JSON claros; no se aceptan imágenes arbitrarias ni JSON inválido.

Si lo expones fuera de tu red local, hazlo detrás de HTTPS (por ejemplo Tailscale/Cloudflare Tunnel) y no publiques el puerto abiertamente a Internet.

## Docker

```bash
docker compose build
docker compose up -d
docker compose logs -f
```

- La imagen usa `node:22.24.0-alpine`, instala Python/Pillow, corre como usuario `node` y ejecuta `start.sh` (registra comandos y arranca el bot).
- `docker-compose.yml` carga `.env` con `env_file` y publica `KOREADER_PORT` (3939 por defecto).
- `deployCommands.js` se ejecuta en cada arranque; si no quieres eso, ejecútalo aparte y cambia el `CMD`.

## Tests

```bash
npm test
```

Cubren feature toggles, vínculos canónicos/migración, bookmarks, Steam, reglas de moderación, eventos atómicos, persistencia de votaciones, índices, hardening de KOReader, frases/tono de Umaru, promesa del quiz y Elo/duelos.

## Seguridad

- Nunca imprimas ni compartas `.env`; rota cualquier token que se haya expuesto en un chat o log.
- Verifica que `.env` tenga `chmod 600`.
- `npm audit --omit=dev` debe quedar sin vulnerabilidades; actualiza dependencias con cuidado y vuelve a correr `npm test`.
- No borres ni hagas commit de archivos ajenos al proyecto (`NOTAS.md`, dumps de Jiten, `nt-api-cambios/`, etc.) sin confirmación.
