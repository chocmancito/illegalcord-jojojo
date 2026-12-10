# Quest Control

Userplugin para Equicord que añade un botón flotante en la página de Quests
(`/quest-home`) con un panel de tarjetas para **iniciar, pausar y reanudar** el
auto-completado de Questify.

No modifica Questify: usa sus funciones exportadas (`getQuestButtonProps`,
`getActiveAutoCompletes`, `getQuestPanelPercentComplete`,
`stopQuestAutoComplete`), así que el comportamiento es idéntico al de los botones
nativos del plugin.

## Requisitos

- **Questify** activado (viene incluido en Equicord).
- En los ajustes de Questify:
  1. Activar **Allow changing dangerous settings**.
  2. En **Auto-complete specific Quest types**, seleccionar al menos un tipo.

El panel detecta esos dos pasos y muestra una guía si falta alguno. No hace falta
el *Konami Code*: ese candado solo aplica al modo totalmente automático
(`source: "auto"`), no al completado manual.

## Uso

1. Abre `discord.com/quest-home`.
2. Arriba a la derecha aparece el botón **Quests**.
3. Al pulsarlo se abre el panel con una tarjeta por quest compatible:
   - Arte de la quest (hero) con el título del juego, el nombre de la misión y
     el tiempo restante.
   - La **recompensa** con su icono (Orbs, objeto in-game, etc.).
   - Barra de progreso con tiempo completado / total y porcentaje.
   - Estado en vivo que reporta Questify (`Completing (07:12)`, `Queued (1)`…).
   - Botón grande **Start** / **Resume** / **Pause** / **Cancel**.
   - **Start all** — encola todas las quests compatibles (con 400 ms entre cada una).
   - **Pause all** — detiene todo lo activo y cancela un *Start all* en curso.

## Ajustes

- **Where to place the Quest Control button**: `top-right` (por defecto),
  `top-left`, `bottom-right`, `bottom-left`.
- **Show the quest artwork and reward on each card**: activado por defecto.
  Desactívalo si prefieres tarjetas compactas sin imágenes.

## Aviso

Automatizar el completado de quests va contra los Términos de Servicio de Discord.
Desde 2026 Discord suspende el acceso a quests y aplica violaciones de
*account standing* de 2 años. Úsalo bajo tu responsabilidad.

## Licencia

GPL-3.0-or-later, igual que Equicord.
