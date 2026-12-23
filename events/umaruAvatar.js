import { handleUmaruAvatarMessage } from "../lib/umaruAvatar.js";

export default {
  name: "messageCreate",
  async execute(message, client) {
    await handleUmaruAvatarMessage(message, client);
  }
};
