import votingCommand from "../commands/slash/voting.js";

export default {
  name: "clientReady",
  once: true,

  async execute(client) {
    await votingCommand.resumePoller?.(client);
  }
};
