import ntToggle from "../lib/nihongoTrackerToggle.js";
import { handleQuizPromiseInteraction } from "../lib/quizPromiseFlow.js";

export default {
  name: "interactionCreate",
  async execute(interaction, client) {
    // Interruptor de NihongoTracker: si está apagado, se bloquea todo lo que usa su API.
    if (!ntToggle.isEnabled()) {
      if (interaction.isAutocomplete() && ntToggle.isApiCommand(interaction.commandName)) {
        return interaction.respond([]).catch(() => {});
      }
      if (interaction.isChatInputCommand() && ntToggle.isApiCommand(interaction.commandName)) {
        return interaction.reply({ content: ntToggle.DISABLED_MESSAGE, flags: 64 }).catch(() => {});
      }
      if (
        (interaction.isButton() && ntToggle.isApiButton(interaction.customId)) ||
        (interaction.isStringSelectMenu() && ntToggle.isApiSelect(interaction.customId))
      ) {
        return interaction.reply({ content: ntToggle.DISABLED_MESSAGE, flags: 64 }).catch(() => {});
      }
    }

    if (interaction.isAutocomplete()) {
      const command = client.commands.get(interaction.commandName);
      if (!command?.autocomplete) return;
      try {
        await command.autocomplete(interaction);
      } catch (err) {
        console.error("Autocomplete error:", err);
      }
      return;
    }

    if (interaction.isStringSelectMenu()) {
      const customId = interaction.customId;

      if (customId.startsWith("ranking_period:") || customId.startsWith("ranking_page:")) {
        const command = client.commands.get("ranking");
        if (command?.handleSelect) {
          try {
            await command.handleSelect(interaction);
          } catch (err) {
            console.error("Select menu error:", err);
          }
        }
        return;
      }

      if (customId.startsWith("mispersonajes_page:")) {
        const command = client.commands.get("mis-personajes");
        if (command?.handleSelect) {
          try {
            await command.handleSelect(interaction);
          } catch (err) {
            console.error("Select menu error:", err);
          }
        }
        return;
      }

      if (customId.startsWith("obrasdisponibles_page")) {
        const command = client.commands.get("obras-disponibles");
        if (command?.handleSelect) {
          try {
            await command.handleSelect(interaction);
          } catch (err) {
            console.error("Select menu error:", err);
          }
        }
        return;
      }

      if (customId.startsWith("obrasdelreto_page")) {
        const command = client.commands.get("obras-del-reto");
        if (command?.handleSelect) {
          try {
            await command.handleSelect(interaction);
          } catch (err) {
            console.error("Select menu error:", err);
          }
        }
        return;
      }

      return;
    }

    if (interaction.isButton()) {
      if (interaction.customId.startsWith("ayuda:")) {
        const ayudaCmd = client.commands.get("ayuda");
        if (ayudaCmd?.handleButton) {
          try {
            await ayudaCmd.handleButton(interaction);
          } catch (err) {
            console.error("Ayuda button error:", err);
            if (!interaction.replied && !interaction.deferred) {
              await interaction.reply({ content: "No pude actualizar la ayuda.", flags: 64 }).catch(() => {});
            }
          }
        }
        return;
      }

      if (interaction.customId.startsWith("quizpromise:")) {
        try {
          await handleQuizPromiseInteraction(interaction);
        } catch (err) {
          console.error("Quiz promise button error:", err);
          if (!interaction.replied && !interaction.deferred) {
            await interaction.reply({ content: "No pude procesar la promesa.", flags: 64 }).catch(() => {});
          }
        }
        return;
      }

      if (interaction.customId.startsWith("duelo:")) {
        const duelCmd = interaction.client.commands.get("duelo");
        if (duelCmd?.handleButton) {
          try {
            await duelCmd.handleButton(interaction);
          } catch (err) {
            console.error("Duel button error:", err);
            if (!interaction.replied && !interaction.deferred) {
              await interaction.reply({ content: "No pude procesar el duelo.", flags: 64 }).catch(() => {});
            }
          }
        }
        return;
      }

      if (interaction.customId === "voting_refresh") {
        const votingCmd = interaction.client.commands.get("voting");
        if (votingCmd?.handleRefresh) {
          try {
            await votingCmd.handleRefresh(interaction);
          } catch (err) {
            console.error("Voting refresh button error:", err);
            if (!interaction.replied && !interaction.deferred) {
              await interaction.reply({ content: "No pude actualizar las votaciones.", flags: 64 }).catch(() => {});
            }
          }
        }
        return;
      }

      if (interaction.customId.startsWith("log_delete:")) {
        const logCmd = interaction.client.commands.get("log");
        if (logCmd?.handleDelete) {
          try {
            await logCmd.handleDelete(interaction);
          } catch (err) {
            console.error("Log delete button error:", err);
            if (!interaction.replied && !interaction.deferred) {
              await interaction.reply({
                content: "No pude borrar el log.",
                flags: 64
              });
            }
          }
        }
        return;
      }
    }

    if (interaction.isChatInputCommand()) {
      const command = client.commands.get(interaction.commandName);
      if (!command) return;
      try {
        await command.execute(interaction);
      } catch (err) {
        console.error("Slash command error:", err);
        const payload = { content: "Error executing command.", flags: 64 };
        if (!interaction.replied && !interaction.deferred) {
          await interaction.reply(payload).catch(() => {});
        } else if (interaction.deferred && !interaction.replied) {
          await interaction.editReply({ content: payload.content }).catch(() => {});
        } else {
          await interaction.followUp(payload).catch(() => {});
        }
      }
    }
  }
};
