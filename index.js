import { Client, GatewayIntentBits, Collection, Partials } from "discord.js";
import dotenv from "dotenv";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { MongoClient } from "mongodb";
import featureToggles from "./lib/featureToggles.js";
import ntToggle from "./lib/nihongoTrackerToggle.js";
import userLinks from "./lib/userLinks.js";
import { ensureIndexes } from "./lib/indexes.js";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessageReactions
  ],
  partials: [Partials.Channel, Partials.Message, Partials.Reaction, Partials.User]
});

client.setMaxListeners(25);
client.commands = new Collection();
client.prefixCommands = new Collection();
client.pendingLinks = new Map();

const mongoClient = new MongoClient(process.env.MONGODB_URI);
await mongoClient.connect();

const db = mongoClient.db("nihongotracker");
client.db = db.collection("btv");

console.log("Mongo connected");

const migratedLinks = await userLinks.migrateLegacyLinks(client.db);
if (migratedLinks > 0) {
  console.log(`[userLinks] Migrados ${migratedLinks} vínculo(s) legacy al esquema canónico`);
}

const indexResult = await ensureIndexes(client.db);
console.log(`[indexes] ${indexResult.created} índice(s) listos${indexResult.failed ? `, ${indexResult.failed} con error` : ""}`);

await featureToggles.load(client.db);
client.featureToggles = featureToggles;
console.log("[featureToggles] logs=%s personajes=%s", featureToggles.isEnabled("logs"), featureToggles.isEnabled("personajes"));

await ntToggle.load(client.db);
client.ntToggle = ntToggle;
console.log("[ntToggle] NihongoTracker=%s", ntToggle.isEnabled() ? "ON" : "OFF");

const slashPath = path.join(__dirname, "commands", "slash");
if (fs.existsSync(slashPath)) {
  const slashFiles = fs.readdirSync(slashPath).filter(f => f.endsWith(".js"));

  for (const file of slashFiles) {
    const command = await import(`./commands/slash/${file}`);

    if (command.default?.data) {
      client.commands.set(command.default.data.name, command.default);
      console.log("Loaded slash:", command.default.data.name);
    }
  }
}

const eventsPath = path.join(__dirname, "events");
const eventFiles = fs.readdirSync(eventsPath).filter(f => f.endsWith(".js"));

for (const file of eventFiles) {
  const event = await import(`./events/${file}`);
  const eventData = event.default;

  if (!eventData?.name || !eventData?.execute) continue;

  // Envolvemos todos los listeners para que un error no manejado en uno no tumbe el proceso.
  const runEvent = (...args) => {
    Promise.resolve()
      .then(() => eventData.execute(...args, client))
      .catch(err => console.error(`[event:${eventData.name}] Error no manejado:`, err));
  };

  if (eventData.once) {
    client.once(eventData.name, runEvent);
  } else {
    client.on(eventData.name, runEvent);
  }

  console.log("Loaded event:", eventData.name);
}

client.on("clientReady", () => {
  console.log(`Logged in as ${client.user.tag}`);
});

await client.login(process.env.BOT_TOKEN);