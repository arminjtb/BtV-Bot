import { test } from "node:test";
import assert from "node:assert/strict";
import {
  SteamError,
  buildDealMessages,
  clampThreshold,
  evaluateWishlist,
  fetchStoreItems,
  formatDealValue,
  getSteamConfig,
  getWishlist,
  parseProfileXml,
  parseSteamInput,
  resolveSteamAccount,
  revertFailedNotifications
} from "../lib/steam.js";

const XML_SAMPLE = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<profile>
  <steamID64>76561197960287930</steamID64>
  <steamID><![CDATA[Gabe Newell]]></steamID>
  <onlineState>offline</onlineState>
  <stateMessage><![CDATA[]]></stateMessage>
  <privacyState>public</privacyState>
  <avatarMedium>https://avatars.example/a_b.jpg?x=1&amp;y=2</avatarMedium>
</profile>`;

function deal(appId, discount, extra = {}) {
  const finalCents = Math.round(1000 * (100 - discount) / 100);
  return {
    appId,
    name: `Game ${appId}`,
    purchasable: true,
    discountPercent: discount,
    finalCents,
    initialCents: 1000,
    finalFormatted: `$${(finalCents / 100).toFixed(2)}`,
    initialFormatted: "$10.00",
    storeUrl: `https://store.steampowered.com/app/${appId}/`,
    ...extra
  };
}

test("getSteamConfig: defaults, normalización y clamped del umbral", () => {
  assert.deepEqual(getSteamConfig({}), {
    cc: "MX",
    apiKey: null,
    pollMinutes: 360,
    defaultThreshold: 20
  });

  assert.deepEqual(
    getSteamConfig({
      STEAM_CC: "us",
      STEAM_API_KEY: "  key123  ",
      STEAM_POLL_MINUTES: "30",
      STEAM_DEFAULT_THRESHOLD: "150"
    }),
    { cc: "US", apiKey: "key123", pollMinutes: 30, defaultThreshold: 100 }
  );

  assert.equal(getSteamConfig({ STEAM_CC: "USA" }).cc, "US");
  assert.equal(getSteamConfig({ STEAM_CC: "1" }).cc, "MX");
  assert.equal(getSteamConfig({ STEAM_POLL_MINUTES: "abc" }).pollMinutes, 360);
  assert.equal(getSteamConfig({ STEAM_POLL_MINUTES: "0" }).pollMinutes, 360);
  assert.equal(getSteamConfig({ STEAM_DEFAULT_THRESHOLD: "-5" }).defaultThreshold, 0);
  assert.equal(getSteamConfig({ STEAM_DEFAULT_THRESHOLD: "abc" }).defaultThreshold, 20);
  assert.equal(clampThreshold(55.6), 56);
});

test("parseSteamInput: SteamID64, URLs de perfil y vanity", () => {
  assert.deepEqual(parseSteamInput("76561197960287930"), {
    type: "steamid",
    steamId: "76561197960287930"
  });
  assert.deepEqual(parseSteamInput("  https://steamcommunity.com/profiles/76561197960287930/  "), {
    type: "steamid",
    steamId: "76561197960287930"
  });
  assert.deepEqual(parseSteamInput("https://steamcommunity.com/id/gaben/home"), {
    type: "vanity",
    vanity: "gaben"
  });
  assert.deepEqual(parseSteamInput("steamcommunity.com/id/My_Name-1/?xml=1"), {
    type: "vanity",
    vanity: "My_Name-1"
  });
  assert.deepEqual(parseSteamInput("gaben"), { type: "vanity", vanity: "gaben" });
  assert.equal(parseSteamInput(""), null);
  assert.equal(parseSteamInput("   "), null);
  assert.equal(parseSteamInput("https://example.com/gaben"), null);
  assert.equal(parseSteamInput("12345"), null);
  assert.equal(parseSteamInput("bad vanity!"), null);
});

test("parseProfileXml: extrae campos, entidades y rechaza XML inválido", () => {
  const profile = parseProfileXml(XML_SAMPLE);
  assert.deepEqual(profile, {
    steamId: "76561197960287930",
    personaName: "Gabe Newell",
    avatar: "https://avatars.example/a_b.jpg?x=1&y=2",
    privacyState: "public",
    profileUrl: "https://steamcommunity.com/profiles/76561197960287930/"
  });

  assert.equal(parseProfileXml("<profile></profile>"), null);
  assert.equal(parseProfileXml(""), null);
  assert.equal(parseProfileXml(null), null);
  assert.equal(parseProfileXml("<profile><steamID64>123</steamID64></profile>"), null);
});

test("resolveSteamAccount: SteamID64 y vanity vía XML", async () => {
  const visited = [];
  const http = {
    get: async url => {
      visited.push(url);
      return { data: XML_SAMPLE };
    }
  };

  const byId = await resolveSteamAccount("76561197960287930", {
    config: getSteamConfig({}),
    http
  });
  assert.equal(byId.steamId, "76561197960287930");
  assert.equal(byId.personaName, "Gabe Newell");
  assert.equal(byId.privacyState, "public");
  assert.equal(byId.profileUrl, "https://steamcommunity.com/profiles/76561197960287930/");
  assert.equal(visited[0], "https://steamcommunity.com/profiles/76561197960287930/?xml=1");

  const byVanity = await resolveSteamAccount("https://steamcommunity.com/id/gaben/", {
    config: getSteamConfig({}),
    http
  });
  assert.equal(byVanity.steamId, "76561197960287930");
  assert.equal(visited[1], "https://steamcommunity.com/id/gaben/?xml=1");

  await assert.rejects(
    () => resolveSteamAccount("!!!", { config: getSteamConfig({}), http }),
    err => err instanceof SteamError && err.code === "STEAM_INVALID_INPUT"
  );
});

test("resolveSteamAccount: si el XML de vanity da 404 usa ResolveVanityURL con key", async () => {
  const calls = [];
  const http = {
    get: async (url, options = {}) => {
      calls.push({ url, params: options.params || null });
      if (url.includes("/id/notfound/")) {
        const err = new Error("Not found");
        err.response = { status: 404 };
        throw err;
      }
      if (url.includes("ResolveVanityURL")) {
        return { data: { response: { success: 1, steamid: "76561197960287930" } } };
      }
      if (url.includes("/profiles/76561197960287930/")) {
        return { data: XML_SAMPLE };
      }
      throw new Error(`URL inesperada: ${url}`);
    }
  };

  const account = await resolveSteamAccount("notfound", {
    config: getSteamConfig({ STEAM_API_KEY: "test-key" }),
    http
  });

  assert.equal(account.steamId, "76561197960287930");
  assert.equal(account.personaName, "Gabe Newell");
  assert.ok(calls.some(call => call.url.includes("ResolveVanityURL") && call.params.key === "test-key"));
});

test("getWishlist: devuelve appids únicos y valida SteamID", async () => {
  const calls = [];
  const http = {
    get: async (url, options) => {
      calls.push({ url, params: options.params });
      return {
        data: {
          response: {
            items: [{ appid: 10 }, { appid: "20" }, { appid: 10 }, { appid: null }]
          }
        }
      };
    }
  };

  const ids = await getWishlist("76561197960287930", { config: getSteamConfig({}), http });
  assert.deepEqual(ids, [10, 20]);
  assert.ok(calls[0].url.includes("IWishlistService/GetWishlist/v1/"));
  assert.equal(calls[0].params.steamid, "76561197960287930");
  assert.equal(calls[0].params.key, undefined);

  await assert.rejects(
    () => getWishlist("no-es-id", { config: getSteamConfig({}), http }),
    err => err instanceof SteamError && err.code === "STEAM_INVALID_STEAMID"
  );
});

test("getWishlist: distingue vacía de privada con el contador y tolera key inválida", async () => {
  const privateHttp = {
    get: async url => {
      if (url.includes("GetWishlist/v1")) return { data: { response: {} } };
      if (url.includes("GetWishlistItemCount/v1")) return { data: { response: { count: 3 } } };
      throw new Error("URL inesperada");
    }
  };
  await assert.rejects(
    () => getWishlist("76561197960287930", { config: getSteamConfig({}), http: privateHttp }),
    err => err instanceof SteamError && err.code === "STEAM_WISHLIST_PRIVATE"
  );

  const emptyHttp = {
    get: async url => {
      if (url.includes("GetWishlist/v1")) return { data: { response: {} } };
      if (url.includes("GetWishlistItemCount/v1")) return { data: { response: { count: 0 } } };
      throw new Error("URL inesperada");
    }
  };
  assert.deepEqual(
    await getWishlist("76561197960287930", { config: getSteamConfig({}), http: emptyHttp }),
    []
  );

  const keyCalls = [];
  const keyFallbackHttp = {
    get: async (url, options) => {
      keyCalls.push(options.params);
      if (options.params.key) {
        const err = new Error("Forbidden");
        err.response = { status: 403 };
        throw err;
      }
      return { data: { response: { items: [{ appid: 77 }] } } };
    }
  };
  const ids = await getWishlist("76561197960287930", {
    config: getSteamConfig({ STEAM_API_KEY: "bad-key" }),
    http: keyFallbackHttp
  });
  assert.deepEqual(ids, [77]);
  assert.equal(keyCalls.length, 2);
  assert.equal(keyCalls[0].key, "bad-key");
  assert.equal(keyCalls[1].key, undefined);
});

test("fetchStoreItems: chunks, payload, parseo de precios y elementos sin compra", async () => {
  const requests = [];
  const delays = [];
  const http = {
    get: async (url, options) => {
      const payload = JSON.parse(options.params.input_json);
      requests.push({ url, payload });
      const items = payload.ids.map(({ appid }) => {
        if (appid === 100) {
          return {
            success: 1,
            appid: 100,
            name: "Juego de Pago",
            store_url_path: "app/100/Juego_de_Pago",
            best_purchase_option: {
              discount_pct: "50",
              final_price_in_cents: 499,
              original_price_in_cents: 999,
              formatted_final_price: "$4.99",
              formatted_original_price: "$9.99"
            }
          };
        }
        if (appid === 101) {
          return { success: 0, appid: 101 };
        }
        return {
          success: 1,
          appid: 102,
          name: "Juego Gratis",
          store_url_path: "app/102/Juego_Gratis",
          best_purchase_option: null
        };
      });
      return { data: { response: { store_items: items } } };
    }
  };

  const result = await fetchStoreItems([100, 101, 102, 100], {
    config: getSteamConfig({ STEAM_CC: "mx" }),
    http,
    chunkSize: 2,
    delayMs: 10,
    sleepFn: async ms => { delays.push(ms); }
  });

  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].payload.ids, [{ appid: 100 }, { appid: 101 }]);
  assert.deepEqual(requests[1].payload.ids, [{ appid: 102 }]);
  assert.equal(requests[0].payload.context.language, "spanish");
  assert.equal(requests[0].payload.context.country_code, "MX");
  assert.equal(requests[0].payload.data_request.include_basic_info, true);
  assert.ok(requests[0].url.includes("IStoreBrowseService/GetItems/v1/"));
  assert.deepEqual(delays, [10]);

  assert.equal(result.length, 2);
  const paid = result.find(item => item.appId === 100);
  assert.deepEqual(paid, {
    appId: 100,
    name: "Juego de Pago",
    purchasable: true,
    discountPercent: 50,
    finalCents: 499,
    initialCents: 999,
    finalFormatted: "$4.99",
    initialFormatted: "$9.99",
    storeUrl: "https://store.steampowered.com/app/100/Juego_de_Pago/"
  });

  const free = result.find(item => item.appId === 102);
  assert.deepEqual(free, {
    appId: 102,
    name: "Juego Gratis",
    purchasable: false,
    discountPercent: 0,
    finalCents: null,
    initialCents: null,
    finalFormatted: null,
    initialFormatted: null,
    storeUrl: "https://store.steampowered.com/app/102/Juego_Gratis/"
  });

  assert.deepEqual(await fetchStoreItems([], { http }), []);
  assert.equal(requests.length, 2);
});

test("evaluateWishlist: avisa una vez por descuento, se reinicia en 0% y avisa si sube", () => {
  const now = new Date("2026-01-02T03:04:05.000Z");
  const later = new Date(now.getTime() + 60_000);

  const first = evaluateWishlist([deal(1, 30), deal(2, 10), deal(3, 25)], {}, 20, now);
  assert.deepEqual(first.notifications.map(item => item.appId), [1, 3]);
  assert.equal(first.nextItems["1"].notifiedDiscount, 30);
  assert.equal(first.nextItems["1"].notifiedAt.getTime(), now.getTime());
  assert.equal(first.nextItems["1"].lastDiscount, 30);
  assert.equal(first.nextItems["1"].lastFinal, 700);
  assert.equal(first.nextItems["2"].notifiedDiscount, null);
  assert.equal(first.nextItems["2"].notifiedAt, null);
  assert.equal(first.nextItems["3"].notifiedDiscount, 25);

  const second = evaluateWishlist([deal(1, 30), deal(2, 10), deal(3, 25)], first.nextItems, 20, later);
  assert.deepEqual(second.notifications, []);
  assert.equal(second.nextItems["1"].notifiedDiscount, 30);
  assert.equal(second.nextItems["1"].notifiedAt.getTime(), now.getTime());

  const third = evaluateWishlist(
    [deal(1, 40), { appId: 2, missing: true }, deal(3, 25)],
    second.nextItems,
    20,
    later
  );
  assert.deepEqual(third.notifications.map(item => item.appId), [1]);
  assert.equal(third.nextItems["1"].notifiedDiscount, 40);
  assert.equal(third.nextItems["2"].lastDiscount, 10);

  const fourth = evaluateWishlist([deal(1, 25)], third.nextItems, 20, later);
  assert.deepEqual(fourth.notifications, []);
  assert.equal(fourth.nextItems["1"].notifiedDiscount, 40);

  const fifth = evaluateWishlist([deal(1, 0)], fourth.nextItems, 20, later);
  assert.deepEqual(fifth.notifications, []);
  assert.equal(fifth.nextItems["1"].notifiedDiscount, null);
  assert.equal(fifth.nextItems["1"].notifiedAt, null);
  assert.equal(fifth.nextItems["1"].lastDiscount, 0);

  const sixth = evaluateWishlist([deal(1, 25)], fifth.nextItems, 20, later);
  assert.deepEqual(sixth.notifications.map(item => item.appId), [1]);
  assert.equal(sixth.nextItems["1"].notifiedDiscount, 25);
});

test("evaluateWishlist: umbral 0, no comprables, missing y forceNotify", () => {
  const now = new Date("2026-02-01T00:00:00.000Z");

  const anyDeal = evaluateWishlist([deal(1, 5), deal(2, 0)], {}, 0, now);
  assert.deepEqual(anyDeal.notifications.map(item => item.appId), [1]);
  assert.equal(anyDeal.nextItems["2"].notifiedDiscount, null);

  const below = evaluateWishlist([deal(1, 19)], {}, 20, now);
  assert.deepEqual(below.notifications, []);
  assert.equal(below.nextItems["1"].lastDiscount, 19);
  assert.equal(below.nextItems["1"].notifiedDiscount, null);

  const unpurchasable = evaluateWishlist([deal(1, 50, { purchasable: false })], {}, 20, now);
  assert.deepEqual(unpurchasable.notifications, []);
  assert.equal(unpurchasable.nextItems["1"].notifiedDiscount, null);

  const state = evaluateWishlist([deal(1, 30)], {}, 20, now).nextItems;
  const missing = evaluateWishlist(
    [{ appId: 1, missing: true }, { appId: 999, missing: true }],
    state,
    20,
    now
  );
  assert.deepEqual(missing.notifications, []);
  assert.deepEqual(missing.nextItems["1"], state["1"]);
  assert.equal(missing.nextItems["999"], undefined);

  const forced = evaluateWishlist(
    [deal(1, 30), deal(2, 20), deal(3, 5)],
    state,
    20,
    now,
    { forceNotify: true }
  );
  assert.deepEqual(forced.notifications.map(item => item.appId), [1, 2]);
  assert.equal(forced.nextItems["1"].notifiedAt.getTime(), now.getTime());
  assert.equal(forced.nextItems["2"].notifiedDiscount, 20);
});

test("revertFailedNotifications: restaura el estado anterior de los avisos fallidos", () => {
  const prevAt = new Date("2026-01-01T00:00:00.000Z");
  const now = new Date("2026-01-02T00:00:00.000Z");
  const previous = {
    "1": { notifiedDiscount: 30, notifiedAt: prevAt },
    "2": {}
  };
  const next = {
    "1": { lastDiscount: 40, notifiedDiscount: 40, notifiedAt: now },
    "2": { lastDiscount: 25, notifiedDiscount: 25, notifiedAt: now },
    "3": { lastDiscount: 20, notifiedDiscount: 20, notifiedAt: now }
  };

  const reverted = revertFailedNotifications(next, previous, [
    { appId: 1 },
    { appId: 2 },
    { appId: 3 }
  ]);
  assert.equal(reverted["1"].notifiedDiscount, 30);
  assert.equal(reverted["1"].notifiedAt, prevAt);
  assert.equal(reverted["1"].lastDiscount, 40);
  assert.equal(reverted["2"].notifiedDiscount, null);
  assert.equal(reverted["2"].notifiedAt, null);
  assert.equal(reverted["3"].notifiedDiscount, null);
  assert.equal(reverted["3"].notifiedAt, null);
  assert.equal(next["1"].notifiedDiscount, 40);
});

test("formatDealValue y buildDealMessages: embeds, chunks y prueba manual", () => {
  assert.equal(
    formatDealValue({ discountPercent: 50, finalFormatted: "$4.99", initialFormatted: "$9.99" }),
    "**-50%** · $4.99 · antes ~~$9.99~~"
  );
  assert.equal(
    formatDealValue({ discountPercent: 25, finalFormatted: "$3.00", initialFormatted: null }),
    "**-25%** · $3.00"
  );

  assert.deepEqual(buildDealMessages([], 20), []);

  const deals = Array.from({ length: 10 }, (_, index) => deal(index + 1, 50));
  const messages = buildDealMessages(deals, 20, { test: true });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].embeds.length, 2);
  assert.equal(messages[0].embeds[0].data.fields.length, 8);
  assert.equal(messages[0].embeds[1].data.fields.length, 2);
  assert.deepEqual(messages[0].allowedMentions, { parse: [] });
  assert.match(messages[0].content, /10 juego\(s\)/);
  assert.match(messages[0].content, /≥ 20%/);
  assert.match(messages[0].embeds[0].data.title, /Prueba/);
  assert.match(messages[0].embeds[0].data.footer.text, /prueba manual/);
  assert.match(
    messages[0].embeds[0].data.fields[0].value,
    /https:\/\/store\.steampowered\.com\/app\/1\//
  );

  const many = Array.from({ length: 81 }, (_, index) => deal(index + 1, 60));
  const manyMessages = buildDealMessages(many, 20);
  assert.equal(manyMessages.length, 6);
  assert.equal(manyMessages[0].embeds.length, 2);
  assert.equal(manyMessages[0].content.length > 0, true);
  assert.equal(manyMessages[1].content, undefined);
  assert.equal(manyMessages[5].embeds.length, 1);
  assert.equal(manyMessages[5].content, undefined);
});
