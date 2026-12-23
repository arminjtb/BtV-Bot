// Escucha las respuestas escritas en el canal para el quiz nativo de Umaru.
import nativeQuiz from "../lib/nativeQuiz.js";

export default {
  name: "messageCreate",
  async execute(message) {
    try {
      await nativeQuiz.handleQuizAnswerMessage(message);
    } catch (err) {
      console.error("[nativeQuiz] Error procesando respuesta:", err?.message || err);
    }
  }
};
