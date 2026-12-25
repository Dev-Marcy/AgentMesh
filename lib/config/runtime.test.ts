import assert from "node:assert/strict";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import {
  ConfigError,
  configProblems,
  discoveryConfig,
  endpointConfig,
  executionConfig,
  modelConfig,
  type Env,
  type Mode,
} from "./runtime";

const signer = Keypair.random();
const accounts = [Keypair.random(), Keypair.random(), Keypair.random()].map((key) => key.publicKey());
const valid: Env = {
  STELLAR_AGENT_ACCOUNTS: accounts.join(","),
  STELLAR_EXECUTOR_SECRET: signer.secret(),
  STELLAR_EXECUTION_DESTINATION: accounts[0],
  GROQ_API_KEY: "test-model-key",
};
const all: Mode[] = ["discovery", "model", "execution", "endpoints"];

test("a complete setup has no problems", () => {
  assert.deepEqual(configProblems(all, valid), []);
  assert.deepEqual(discoveryConfig(valid).accounts, accounts);
  assert.equal(modelConfig(valid).provider, "groq");
  assert.equal(executionConfig(valid).amountXlm, "0.0000001");
  assert.equal(endpointConfig(valid).port, 4000);
});

test("surrounding whitespace and stray commas are ignored", () => {
  const padded: Env = {
    STELLAR_AGENT_ACCOUNTS: ` ${accounts[0]} , ${accounts[1]},, `,
    STELLAR_EXECUTOR_SECRET: `  ${signer.secret()}\n`,
    STELLAR_EXECUTION_DESTINATION: `${accounts[0]} `,
    ANTHROPIC_API_KEY: " test-model-key ",
    GROQ_API_KEY: "   ",
    BACKEND_URL: " http://127.0.0.1:4000/ ",
  };
  assert.deepEqual(configProblems(all, padded), []);
  assert.deepEqual(discoveryConfig(padded).accounts, accounts.slice(0, 2));
  assert.equal(executionConfig(padded).secret, signer.secret());
  assert.deepEqual(modelConfig(padded), { provider: "anthropic", apiKey: "test-model-key" });
  assert.equal(endpointConfig(padded).backendUrl, "http://127.0.0.1:4000");
});

test("an empty environment still allows read-only discovery and endpoints", () => {
  assert.deepEqual(discoveryConfig({}).accounts, []);
  assert.deepEqual(configProblems(["discovery", "endpoints"], {}), []);
});

test("partial configurations name every missing field", () => {
  assert.deepEqual(configProblems(["model", "execution"], {}), [
    "GROQ_API_KEY or ANTHROPIC_API_KEY is required",
    "STELLAR_EXECUTOR_SECRET is required",
    "STELLAR_EXECUTION_DESTINATION is required",
  ]);
  assert.deepEqual(configProblems(["execution"], { STELLAR_EXECUTOR_SECRET: signer.secret() }), [
    "STELLAR_EXECUTION_DESTINATION is required",
  ]);
});

test("only Testnet is accepted", () => {
  assert.deepEqual(configProblems(["discovery"], { STELLAR_NETWORK: "testnet" }), []);
  assert.match(configProblems(["discovery"], { STELLAR_NETWORK: "mainnet" })[0], /^STELLAR_NETWORK/);
  assert.match(configProblems(["execution"], { ...valid, STELLAR_HORIZON_URL: "https://horizon.stellar.org" })[0], /Mainnet/);
  assert.match(configProblems(["discovery"], { STELLAR_HORIZON_URL: "http://horizon.local" })[0], /^STELLAR_HORIZON_URL must/);
});

test("invalid account lists are reported by position", () => {
  const env: Env = { STELLAR_AGENT_ACCOUNTS: `${accounts[0]},G...,${accounts[0]}` };
  assert.deepEqual(configProblems(["discovery"], env), [
    "STELLAR_AGENT_ACCOUNTS entry 2 is not a G... account",
    "STELLAR_AGENT_ACCOUNTS lists an account twice",
  ]);
});

test("bad amounts and endpoints are rejected", () => {
  for (const amount of ["0", "-1", "1.00000001", "abc"]) {
    assert.equal(configProblems(["execution"], { ...valid, STELLAR_EXECUTION_AMOUNT_XLM: amount }).length, 1, amount);
  }
  assert.equal(configProblems(["endpoints"], { BACKEND_URL: "localhost:4000", PORT: "70000" }).length, 2);
});

test("errors never contain a configured value", () => {
  // Each value is wrong for its field, including a real secret pasted into the wrong one.
  const env: Env = {
    STELLAR_NETWORK: "secretnet",
    STELLAR_HORIZON_URL: "ftp://user:hunter2@host",
    STELLAR_AGENT_ACCOUNTS: signer.secret(),
    STELLAR_EXECUTOR_SECRET: "Snot-a-seed",
    STELLAR_EXECUTION_DESTINATION: signer.secret(),
    STELLAR_EXECUTION_AMOUNT_XLM: "lots",
    NEXT_PUBLIC_APP_URL: "nonsense",
    PORT: "eighty",
  };
  const message = new ConfigError(configProblems(all, env)).message;
  for (const [name, value] of Object.entries(env)) {
    assert.equal(message.includes(value as string), false, name);
  }
  assert.equal(message.includes("hunter2"), false);
});
