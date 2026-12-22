"use strict";

const assert = require("assert");
const EventEmitter = require("events");
const { MqttFlagSanitizer } = require("../src/api/socket/detail/flagSanitizer");
const { buildProxy, buildStream } = require("../src/api/socket/detail/buildStream");
const mqttPacket = require("mqtt-packet");

describe("MQTT PUBACK flag sanitizer", function () {
  it("normalizes only PUBACK reserved bits across arbitrary chunk boundaries", function () {
    const raw = Buffer.from([0x4f, 0x02, 0x00, 0x2a]);
    for (let split = 0; split <= raw.length; split++) {
      const sanitizer = new MqttFlagSanitizer();
      const first = sanitizer.push(raw.subarray(0, split));
      const second = sanitizer.push(raw.subarray(split));
      const output = Buffer.concat([first, second]);
      assert.deepStrictEqual(output, Buffer.from([0x40, 0x02, 0x00, 0x2a]), `split at ${split}`);
      assert.strictEqual(sanitizer.normalizedCount, 1, `one PUBACK normalized at split ${split}`);
    }
  });

  it("leaves valid MQTT packets byte-for-byte unchanged", function () {
    const sanitizer = new MqttFlagSanitizer();
    const packet = Buffer.from([0x40, 0x02, 0x00, 0x01, 0xD0, 0x00]);
    assert.deepStrictEqual(sanitizer.push(packet), packet);
    assert.strictEqual(sanitizer.normalizedCount, 0);
  });

  it("normalizes a malformed PUBACK in buildStream before mqtt-packet parses it", async function () {
    class FakeWebSocket extends EventEmitter {
      constructor() { super(); this.readyState = 0; }
      send(_data, callback) { if (callback) callback(); }
      terminate() { this.readyState = 3; }
    }
    const ws = new FakeWebSocket();
    const stream = buildStream({}, ws, buildProxy());
    const received = [];
    stream.on("data", chunk => received.push(Buffer.from(chunk)));
    ws.readyState = 1;
    ws.emit("open");
    ws.emit("message", Buffer.from([0x4f, 0x02]));
    ws.emit("message", Buffer.from([0x00, 0x2a, 0xd0, 0x00]));
    await new Promise(resolve => setImmediate(resolve));
    stream.destroy();

    const parser = mqttPacket.parser({ protocolVersion: 4 });
    const packets = [];
    let parseError;
    parser.on("packet", packet => packets.push(packet));
    parser.on("error", error => { parseError = error; });
    parser.parse(Buffer.concat(received));
    assert.ifError(parseError);
    assert.strictEqual(packets.length, 2);
    assert.strictEqual(packets[0].cmd, "puback");
    assert.strictEqual(packets[1].cmd, "pingresp");
    assert.deepStrictEqual(Buffer.concat(received), Buffer.from([0x40, 0x02, 0x00, 0x2a, 0xd0, 0x00]));
  });

  it("fails safe without modifying bytes if packet framing becomes invalid", function () {
    let reported = 0;
    const sanitizer = new MqttFlagSanitizer({ onFramingLost: () => reported++ });
    const broken = Buffer.from([0x00, 0x4f, 0x02, 0x00, 0x01]);
    assert.deepStrictEqual(sanitizer.push(broken), broken);
    const later = Buffer.from([0x4f, 0x02, 0x00, 0x01]);
    assert.deepStrictEqual(sanitizer.push(later), later);
    assert.strictEqual(reported, 1);
    assert.strictEqual(sanitizer.normalizedCount, 0);
  });
});
