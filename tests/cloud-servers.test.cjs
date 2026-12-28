const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const html = fs.readFileSync(process.env.DRAKO_HTML || path.join(__dirname, "..", "dist", "index.html"), "utf8");
const sourceLine = prefix => {
  const line = html.split(/\r?\n/).find(value => value.startsWith(prefix));
  assert.ok(line, `Expected app source starting with ${prefix}`);
  return line;
};

const appCode = [
  sourceLine("const cloudChannelKey="),
  sourceLine("const commit="),
  sourceLine("function mapCloudChannel("),
  sourceLine("async function loadCloudServers("),
  sourceLine("function applyCloudServerList("),
  sourceLine("function mergeCloudMessage("),
  sourceLine("function cloudMessageFromRow("),
  sourceLine("async function sendCloudChannelMessage("),
  sourceLine("async function createCloudChannel("),
  sourceLine("async function createCloudServer(")
].join("\n");

function harness(initialTables = {}) {
  const tables = Object.fromEntries(
    ["servers", "server_roles", "server_members", "server_member_roles", "server_categories", "server_channels", "server_messages"]
      .map(name => [name, initialTables[name] || []])
  );
  const queries = [];
  const writes = [];
  const failures = [];
  let newChannelId = 0;

  function builder(table) {
    const filters = [];
    let insertValue;
    let result;
    const query = {
      select() { return query; },
      eq(column, value) { filters.push(row => row[column] === value); return query; },
      in(column, values) { filters.push(row => values.includes(row[column])); return query; },
      order() { return query; },
      limit() { return query; },
      single() { return query; },
      insert(value) {
        insertValue = value;
        writes.push({ table, value });
        if (table === "server_channels" && !value.id) {
          result = { ...value, id: `channel-cloud-${++newChannelId}` };
        } else if (table === "server_messages" && !value.id) {
          result = { ...value, id: 17, author_id: context.cloudId, created_at: "2025-01-01T00:00:00Z" };
        } else {
          result = value;
        }
        tables[table].push(result);
        return query;
      },
      then(resolve, reject) {
        const value = insertValue
          ? { data: result, error: null }
          : { data: tables[table].filter(row => filters.every(filter => filter(row))), error: null };
        return Promise.resolve(value).then(resolve, reject);
      }
    };
    return query;
  }

  const context = {
    console,
    Date,
    Map,
    Set,
    Object,
    Array,
    String,
    Math,
    localStorage: {},
    cloudId: "11111111-1111-4111-8111-111111111111",
    S: { servers: [], users: {} },
    KEY: "drako-test",
    snap: null,
    sid: "",
    cid: "",
    dm: null,
    tables,
    queries,
    writes,
    failures,
    cloudFailure: (error, operation) => failures.push({ error, operation }),
    alertBox: message => failures.push({ message }),
    people: async ids => {
      for (const id of ids) context.S.users[id] ||= { id, name: "Member", on: true };
      return true;
    },
    srv: () => context.S.servers.find(server => server.id === context.sid) || {},
    draw() {},
    save() {},
    bar() {},
    strip() { return ""; },
    configureCloudServerRealtime() {},
    sb: {
      from(table) {
        queries.push(table);
        return builder(table);
      },
      async rpc(name, args) {
        assert.equal(name, "drako_create_server");
        const id = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        tables.servers.push({ id, owner_id: context.cloudId, name: args.p_name, description: "", icon_url: args.p_icon_url, settings: args.p_settings });
        tables.server_roles.push(
          { server_id: id, id: "todos", name: "Miembro", color: "#9495ad", hoist: false, permissions: ["escribir", "voz", "ver"], position: 0, is_default: true },
          { server_id: id, id: "admin", name: "Admin", color: "#ff7b54", hoist: true, permissions: ["escribir", "voz", "canales", "server"], position: 1, is_default: false }
        );
        tables.server_members.push({ server_id: id, user_id: context.cloudId });
        tables.server_member_roles.push(
          { server_id: id, user_id: context.cloudId, role_id: "todos" },
          { server_id: id, user_id: context.cloudId, role_id: "admin" }
        );
        tables.server_channels.push({ server_id: id, id: "general-cloud-uuid", category_id: null, name: "general", kind: "text", topic: "", position: 0 });
        return { data: id, error: null };
      }
    }
  };
  vm.createContext(context);
  vm.runInContext(appCode, context);
  return context;
}

test("owner-created servers reload by authenticated membership on another device", async () => {
  const firstDevice = harness();
  const created = await vm.runInContext(
    'createCloudServer([null, ["general", "random"], ["voice"]], "Shared", false, "")',
    firstDevice
  );

  assert.equal(created.server.id, "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
  assert.equal(created.server.owner, "me");
  assert.equal(created.server.cloud, true);
  assert.deepEqual(firstDevice.writes.map(write => write.table), ["server_channels", "server_channels"]);
  assert.deepEqual(firstDevice.writes.map(write => write.value.name), ["random", "voice"]);

  const secondDevice = harness(firstDevice.tables);
  const loaded = await vm.runInContext("loadCloudServers()", secondDevice);
  assert.equal(loaded.length, 1);
  assert.equal(loaded[0].id, created.server.id);
  assert.equal(loaded[0].owner, "me");
  assert.deepEqual(Array.from(loaded[0].ch, channel => channel.id), ["general-cloud-uuid", "channel-cloud-1", "channel-cloud-2"]);
});

test("a nonmember gets no server data and triggers no server-table reads", async () => {
  const h = harness();
  h.cloudId = "22222222-2222-4222-8222-222222222222";
  h.tables.servers.push({ id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", owner_id: "11111111-1111-4111-8111-111111111111", name: "Private" });

  const loaded = await vm.runInContext("loadCloudServers()", h);
  assert.equal(loaded.length, 0);
  assert.deepEqual(h.queries, ["server_members"]);
});

test("cloud channel creation uses the returned backend ID", async () => {
  const h = harness();
  const server = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", cloud: true, cats: [], ch: [] };
  const created = await vm.runInContext(
    'createCloudChannel(server, "general", "text", "")',
    Object.assign(h, { server })
  );

  assert.equal(created, true);
  assert.equal(server.ch[0].id, "channel-cloud-1");
  assert.equal(server.ch[0].type, "text");
  assert.equal(h.writes[0].table, "server_channels");
  assert.equal(h.writes[0].value.server_id, server.id);
});

test("cloud messages are sent to Supabase without client-supplied authorship", async () => {
  const h = harness();
  const server = { id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", cloud: true };
  const channel = { id: "channel-cloud-1" };
  h.S.servers = [server];
  h.sid = server.id;
  h.cid = channel.id;
  const sent = await vm.runInContext(
    'sendCloudChannelMessage(server, channel, "hello")',
    Object.assign(h, { server, channel })
  );

  assert.equal(sent, true);
  assert.equal(h.writes[0].table, "server_messages");
  assert.equal(h.writes[0].value.server_id, server.id);
  assert.equal(h.writes[0].value.channel_id, channel.id);
  assert.equal("author_id" in h.writes[0].value, false);
  assert.equal(vm.runInContext('cloudMessageCache.get(cloudChannelKey(server.id, channel.id)).length', Object.assign(h, { server, channel })), 1);
});

test("realtime duplicates are merged by message ID", () => {
  const h = harness();
  const row = { id: 7, server_id: "server", channel_id: "channel", author_id: h.cloudId, body: "hello", created_at: "2025-01-01T00:00:00Z" };
  vm.runInContext('mergeCloudMessage("server", "channel", row); mergeCloudMessage("server", "channel", row)', Object.assign(h, { row }));
  const messages = vm.runInContext('cloudMessageCache.get(cloudChannelKey("server", "channel"))', h);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].remoteId, "7");
});

test("local persistence excludes all cloud servers", () => {
  const h = harness();
  h.S = { servers: [{ id: "local" }, { id: "cloud", cloud: true }] };
  vm.runInContext("commit()", h);
  assert.deepEqual(JSON.parse(h.localStorage[h.KEY]).servers.map(server => server.id), ["local"]);
});
