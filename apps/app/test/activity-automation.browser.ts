import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium, webkit, type Page } from "playwright";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import { z } from "zod";

const root = resolve(import.meta.dirname, "../../..");
const directory = await mkdtemp(join(tmpdir(), "safu-activity-automation-"));
const entry = `
import React from "react";
import {createRoot} from "react-dom/client";
import * as store from ${JSON.stringify(join(root, "apps/app/src/safe-activity.ts"))};
import {SafeActivity} from ${JSON.stringify(join(root, "apps/app/src/components/SafeActivity.tsx"))};
import {automaticContinuationQuery} from ${JSON.stringify(join(root, "apps/app/src/activity-automation.ts"))};
import {createProposal} from '@safu/core';
import {saveSavedSafes,upsertSavedSafe} from ${JSON.stringify(join(root, "apps/app/src/saved-safes.ts"))};
const scope={chainId:1,safe:'0x1111111111111111111111111111111111111111'};
const other={chainId:1,safe:'0x2222222222222222222222222222222222222222'};
const proposal=createProposal({...scope,transaction:{to:other.safe,value:'1',data:'0x',operation:0,safeTxGas:'0',baseGas:'0',gasPrice:'0',gasToken:'0x0000000000000000000000000000000000000000',refundReceiver:'0x0000000000000000000000000000000000000000',nonce:'0'}});
const page={schemaVersion:'safu.safe-import.v1',...scope,kind:'pending',offset:0,source:'safe-transaction-service',retrievedAt:'2026-10-16T00:00:00Z',status:'ok',coverage:'source-page',rows:[{proposal,approvalCandidates:[],examinedApprovals:0,invalidApprovals:0,unsupportedApprovals:0,source:{isExecuted:false,isSuccessful:null,transactionHash:null,blockNumber:null,submissionDate:null,executionDate:null}}],examined:1,rejected:0,duplicates:0,hasMore:false,nextOffset:null};
const view=createRoot(document.getElementById('root'));
const calls=[];
const fixture={
 seed(){localStorage.removeItem(store.SAFE_ACTIVITY_KEY);saveSavedSafes(upsertSavedSafe(upsertSavedSafe([], {...scope,name:'A'}),{...other,name:'B'}));},
 read(){return store.loadSafeActivity();},
 raw(){return localStorage.getItem(store.SAFE_ACTIVITY_KEY);},
 fence(){return store.captureSafeActivityFence(scope);},
 async save(fence){return store.saveSafeActivityPage([],page,{...fence,initialOnly:true});},
 async clear(){const fence=await store.captureSafeActivityFence(scope);return store.removeSafeActivity(store.loadSafeActivity().accounts,scope,fence);},
 async resume(){const fence=await store.captureSafeActivityFence(scope);return store.enableSafeActivityAutomation(scope,fence);},
 async removed(){const stored=store.loadSafeActivity();saveSavedSafes(upsertSavedSafe([],{...other,name:'B'}));return store.removeSafeActivity(stored.accounts,scope,{generation:stored.generation,intent:'orphan-cleanup'});},
 readd(){saveSavedSafes(upsertSavedSafe(upsertSavedSafe([],{...scope,name:'A'}),{...other,name:'B'}));},
 async reset(){localStorage.setItem(store.SAFE_ACTIVITY_KEY,'{broken');return store.resetUnreadableSafeActivity('{broken');},
 async admit(fence){let admitted=false;try{await store.admitSafeActivityScope(scope,fence,()=>{admitted=true;});return {admitted};}catch{return {admitted,refused:true};}},
 async lockAbort(){let release;const hold=new Promise(done=>{release=done;});let ready;const started=new Promise(done=>{ready=done;});const held=navigator.locks.request(store.SAFE_ACTIVITY_LOCK,async()=>{ready();await hold;});await started;const controller=new AbortController();const queued=store.captureSafeActivityFence(scope,{signal:controller.signal});controller.abort(new Error('intentional cancellation'));let refused=false;try{await queued;}catch{refused=true;}release();await held;return {refused};},
 mount(){const pages=['pending','history'].map(kind=>({...page,kind,rows:[],examined:2,rejected:2,hasMore:true,nextOffset:2}));const account={...scope,entries:pages.map(page=>store.safeActivityEntrySchema.parse({role:'ordinary',page}))};const stored={accounts:[account],generation:'legacy',scopes:[]};const automaticOffsets={};for(const kind of ['pending','history']){const query=automaticContinuationQuery(scope,kind,account,stored);if(query)automaticOffsets[kind]=query.offset;}view.render(React.createElement(SafeActivity,{scope,account,busy:false,paused:false,automaticOffsets,automationEpoch:'legacy',onAutoContinue:(kind,offset)=>calls.push({kind,offset}),onContinue:()=>{},onReview:()=>{},onClear:()=>{},onExportTransient:()=>{}}));},
 calls(){return calls.slice();}
};
Reflect.set(window,'activityFixture',fixture);
document.documentElement.dataset.ready='true';
`;
let server: Awaited<ReturnType<typeof createServer>> | undefined;
async function invoke(page: Page, actionName: string, input?: unknown): Promise<unknown> {
  return page.evaluate(
    async ({ method, argument }) => {
      const fixture: unknown = Reflect.get(window, "activityFixture");
      if (typeof fixture !== "object" || fixture === null) throw new Error("Fixture unavailable");
      const action: unknown = Reflect.get(fixture, method);
      if (typeof action !== "function") throw new Error("Fixture action unavailable");
      const value: unknown = await action(argument);
      return value;
    },
    { method: actionName, argument: input },
  );
}
async function record(page: Page, method: string, argument?: unknown) {
  return z.record(z.string(), z.unknown()).parse(await invoke(page, method, argument));
}
async function calls(page: Page) {
  return z
    .array(z.strictObject({ kind: z.enum(["pending", "history"]), offset: z.number() }))
    .parse(await invoke(page, "calls"));
}

try {
  await writeFile(join(directory, "entry.tsx"), entry);
  await writeFile(
    join(directory, "index.html"),
    '<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body style="margin:0"><div style="height:1800px">Scroll to retained activity</div><div id="root"></div><script type="module" src="/entry.tsx"></script></body></html>',
  );
  server = await createServer({
    configFile: false,
    root: directory,
    plugins: [react()],
    optimizeDeps: { include: ["react", "react-dom/client"] },
    resolve: {
      alias: [
        { find: /^@safu\/core$/, replacement: join(root, "packages/core/dist/index.js") },
        { find: /^@safu\/core\/(.*)$/, replacement: join(root, "packages/core/dist/$1.js") },
        { find: "react", replacement: join(root, "apps/app/node_modules/react") },
        { find: "react-dom", replacement: join(root, "apps/app/node_modules/react-dom") },
      ],
    },
    server: { host: "127.0.0.1", port: 0, hmr: false, fs: { allow: [root, directory] } },
  });
  await server.listen();
  const address = server.httpServer?.address();
  assert.ok(address && typeof address === "object");
  const origin = `http://127.0.0.1:${address.port}`;
  await (
    [
      ["chromium", chromium],
      ["webkit", webkit],
    ] as const
  ).reduce<Promise<void>>(async (previous, [engine, launcher]) => {
    await previous;
    const browser = await launcher.launch();
    try {
      const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const errors: string[] = [],
        api: string[] = [];
      context.on("page", (page) => {
        page.on("pageerror", (error) => errors.push(error.message));
        page.on("request", (request) => {
          assert.equal(new URL(request.url()).origin, origin);
          if (new URL(request.url()).pathname.startsWith("/api")) api.push(request.url());
        });
      });
      const a = await context.newPage(),
        b = await context.newPage();
      await Promise.all(
        [a, b].map(async (page) => {
          page.setDefaultTimeout(10_000);
          await page.goto(origin);
          await page.waitForFunction(() => document.documentElement.dataset.ready === "true");
        }),
      );
      await invoke(a, "seed");
      const before = await invoke(a, "fence");
      assert.equal((await record(a, "save", before)).persisted, true);
      await invoke(b, "clear");
      const cleared = await invoke(b, "raw");
      assert.equal((await record(a, "save", before)).discarded, "scope");
      assert.deepEqual(await invoke(a, "admit", before), { admitted: false, refused: true });
      assert.equal(await invoke(a, "raw"), cleared);
      const resumed = await invoke(b, "resume");
      assert.equal((await record(b, "save", resumed)).persisted, true);
      assert.equal((await record(a, "save", before)).discarded, "scope");
      await invoke(b, "removed");
      await invoke(b, "readd");
      assert.equal((await record(a, "save", resumed)).discarded, "generation");
      const newFence = await invoke(b, "fence");
      assert.equal((await record(b, "save", newFence)).persisted, true);
      await invoke(b, "reset");
      assert.equal((await record(a, "save", newFence)).discarded, "generation");
      assert.deepEqual(await invoke(a, "lockAbort"), { refused: true });
      await invoke(a, "mount");
      await a.getByTestId("safe-activity").waitFor();
      assert.deepEqual(await invoke(a, "calls"), []);
      await a.getByTestId("continue-safe-activity-history").scrollIntoViewIfNeeded();
      await a.waitForFunction(() => {
        const fixture: unknown = Reflect.get(window, "activityFixture");
        if (typeof fixture !== "object" || fixture === null) return false;
        const read: unknown = Reflect.get(fixture, "calls");
        if (typeof read !== "function") return false;
        const value: unknown = read();
        return Array.isArray(value) && value.length === 2;
      });
      assert.deepEqual(
        (await calls(a)).toSorted((left, right) => left.kind.localeCompare(right.kind)),
        [
          { kind: "history", offset: 2 },
          { kind: "pending", offset: 2 },
        ],
      );
      await invoke(a, "mount");
      await a.evaluate(
        () =>
          new Promise<void>((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done())),
          ),
      );
      assert.equal((await calls(a)).length, 2, "Rerender cannot repeat visible continuation");
      assert.deepEqual(api, []);
      assert.deepEqual(errors, []);
      console.log(
        JSON.stringify({
          engine,
          nativeLocks: true,
          twoTabClearAndAba: true,
          resetFence: true,
          abortedLock: true,
          scrollCallbacks: 2,
          apiRequests: 0,
          errors,
        }),
      );
      await context.close();
    } finally {
      await browser.close();
    }
  }, Promise.resolve());
} finally {
  await server?.close();
  await rm(directory, { recursive: true, force: true });
}
