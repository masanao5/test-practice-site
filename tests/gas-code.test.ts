import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const source = readFileSync(resolve(process.cwd(), "apps-script/Code.gs"), "utf8");

interface FetchCall {
  url: string;
  options: { method?: string; headers?: Record<string, string>; payload?: string };
}

function loadGas(scriptProps: Record<string, string>, respond: (url: string) => { code: number; body: string; headers?: Record<string, string> }) {
  const userProps = new Map<string, string>();
  const fetches: FetchCall[] = [];
  const sandbox: Record<string, unknown> = {
    PropertiesService: {
      getScriptProperties: () => ({ getProperty: (key: string) => scriptProps[key] ?? null }),
      getUserProperties: () => ({
        getProperty: (key: string) => userProps.get(key) ?? null,
        setProperty: (key: string, value: string) => userProps.set(key, value),
        deleteProperty: (key: string) => userProps.delete(key),
      }),
    },
    UrlFetchApp: {
      fetch: (url: string, options: FetchCall["options"]) => {
        fetches.push({ url, options });
        const r = respond(url);
        return {
          getResponseCode: () => r.code,
          getContentText: () => r.body,
          getAllHeaders: () => r.headers ?? {},
        };
      },
    },
    HtmlService: {
      createTemplateFromFile: () => {
        const template: { appHtml?: string; evaluate?: () => { setTitle: (title: string) => { title: string; html: string } } } = {};
        template.evaluate = () => ({ setTitle: (title: string) => ({ title, html: template.appHtml ?? "" }) });
        return template;
      },
    },
    ScriptApp: { getIdentityToken: () => "id-token-xyz" },
    console,
  };
  vm.createContext(sandbox);
  vm.runInContext(source, sandbox);
  return { sandbox, fetches, userProps };
}

const call = (sandbox: Record<string, unknown>, name: string, ...args: unknown[]) =>
  (sandbox[name] as (...a: unknown[]) => unknown)(...args);

describe("GAS Code.gs（V8 に URL が無い環境）", () => {
  it("URL などの Web API を使わずに APP_URL を読める", () => {
    const { sandbox } = loadGas({ APP_URL: "https://inkstudy.app/" }, () => ({ code: 200, body: "" }));
    expect(sandbox.URL).toBeUndefined();
    expect(call(sandbox, "getAppUrl")).toBe("https://inkstudy.app/");
    const { sandbox: s2 } = loadGas({ APP_URL: "https://inkstudy.app" }, () => ({ code: 200, body: "" }));
    expect(call(s2, "getAppUrl")).toBe("https://inkstudy.app/");
    const { sandbox: s3 } = loadGas({ APP_URL: "https://INKSTUDY.APP/" }, () => ({ code: 200, body: "" }));
    expect(call(s3, "getAppUrl")).toBe("https://inkstudy.app/");
  });

  it("不正な APP_URL は理由のあるエラーで拒否する", () => {
    for (const value of ["http://inkstudy.app/", "https://inkstudy.app/sub/", "https://inkstudy.app/?a=1", "https://inkstudy.app/#x", "https://u:p@inkstudy.app/", "not a url"]) {
      const { sandbox } = loadGas({ APP_URL: value }, () => ({ code: 200, body: "" }));
      expect(() => call(sandbox, "getAppUrl"), value).toThrow("APP_URL");
    }
  });

  it("doGet が画面と資産をサーバー側で取得してインライン化する", () => {
    const html = [
      '<!doctype html><html><head>',
      '<link rel="stylesheet" crossorigin href="/gas-app/assets/style.css">',
      '<link rel="icon" href="/favicon.ico">',
      '</head><body><div id="root"></div>',
      '<script type="module" crossorigin src="/gas-app/assets/index.js"></script>',
      "</body></html>",
    ].join("");
    const { sandbox, fetches } = loadGas({ APP_URL: "https://inkstudy.app/" }, (url) => {
      if (url.endsWith("/gas-app/index.html")) return { code: 200, body: html };
      if (url.endsWith("/gas-app/assets/style.css")) return { code: 200, body: "body{color:red}" };
      if (url.endsWith("/gas-app/assets/index.js")) return { code: 200, body: 'console.log("ok")' };
      return { code: 404, body: "" };
    });
    const page = call(sandbox, "doGet") as { title: string; html: string };
    expect(page.title).toBe("テスト等練習サイト");
    expect(page.html).toContain("<style>body{color:red}</style>");
    expect(page.html).toContain('<script defer>console.log("ok")</script>');
    expect(page.html).not.toContain("src=");
    expect(page.html).not.toContain("favicon");
    expect(fetches.map((f) => f.url)).toEqual([
      "https://inkstudy.app/gas-app/index.html",
      "https://inkstudy.app/gas-app/assets/style.css",
      "https://inkstudy.app/gas-app/assets/index.js",
    ]);
  });

  it("APP_URL と違う配信元の資産は拒否する", () => {
    const html = '<script type="module" src="https://evil.example/x.js"></script>';
    const { sandbox } = loadGas({ APP_URL: "https://inkstudy.app/" }, () => ({ code: 200, body: html }));
    expect(() => call(sandbox, "inlineAssets", html, "https://inkstudy.app/")).toThrow("異なる配信元");
  });

  it("call は /api/ 配下だけを同じ配信元へ中継する", () => {
    const { sandbox, fetches } = loadGas({ APP_URL: "https://inkstudy.app/" }, () => ({ code: 200, body: '{"ok":true}' }));
    const result = call(sandbox, "call", "/api/health", { method: "GET", body: null, headers: {} });
    expect(result).toEqual({ status: 200, body: '{"ok":true}' });
    expect(fetches[0]).toEqual({
      url: "https://inkstudy.app/api/health",
      options: { method: "get", headers: { Accept: "application/json" }, muteHttpExceptions: true, followRedirects: false },
    });
  });

  it("不正なパス・メソッド・本文は中継しない", () => {
    const { sandbox, fetches } = loadGas({ APP_URL: "https://inkstudy.app/" }, () => ({ code: 200, body: "{}" }));
    for (const path of ["/other", "//evil.example/api/x", "/api/../other", "/api/x#frag", "/api/a\\b", "https://evil.example/api/x"]) {
      expect(() => call(sandbox, "call", path, { method: "GET", body: null }), path).toThrow("中継できないAPIパス");
    }
    expect(() => call(sandbox, "call", "/api/x", { method: "PATCH", body: null })).toThrow("中継できないHTTPメソッド");
    expect(() => call(sandbox, "call", "/api/x", { method: "GET", body: "{}" })).toThrow("GETリクエストに本文");
    expect(fetches).toHaveLength(0);
  });

  it("学校アカウント認証だけ IDトークンを付け、Cookie をユーザー単位で保持する", () => {
    const { sandbox, fetches, userProps } = loadGas({ APP_URL: "https://inkstudy.app/" }, (url) => {
      if (url.endsWith("/api/auth/school")) {
        return {
          code: 200,
          body: '{"ok":true}',
          headers: { "Set-Cookie": "__Host-tps_session=abc123; Path=/; Secure; HttpOnly, __Host-tps_csrf=csrf456; Path=/; Secure" },
        };
      }
      return { code: 200, body: '{"ok":true}' };
    });
    call(sandbox, "call", "/api/auth/school", { method: "POST", body: "{}", headers: {} });
    expect(fetches[0].options.headers?.Authorization).toBe("Bearer id-token-xyz");
    expect(userProps.get("cookie:__Host-tps_session")).toBe("abc123");
    expect(userProps.get("cookie:__Host-tps_csrf")).toBe("csrf456");

    call(sandbox, "call", "/api/bootstrap", { method: "POST", body: "{}", headers: { "X-CSRF": "csrf456" } });
    expect(fetches[1].options.headers?.Authorization).toBeUndefined();
    expect(fetches[1].options.headers?.Cookie).toBe("__Host-tps_session=abc123; __Host-tps_csrf=csrf456");
    expect(fetches[1].options.headers?.["X-CSRF"]).toBe("csrf456");
  });
});
