import type { Child } from "hono/jsx";

const css = `
*{box-sizing:border-box}body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"Apple SD Gothic Neo","Malgun Gothic",sans-serif;color:#1f2a24;background:#f6f7f5;font-size:15px}
header{background:#24493a;color:#fff;padding:12px 16px;display:flex;gap:16px;align-items:center;flex-wrap:wrap}
header a{color:#fff;text-decoration:none;opacity:.85}header a.on{opacity:1;font-weight:700;border-bottom:2px solid #fff}
header .me{margin-left:auto;font-size:13px;opacity:.7}
main{max-width:1000px;margin:0 auto;padding:16px}
h1{font-size:20px;margin:8px 0 16px}h2{font-size:16px;margin:0 0 12px}
section{background:#fff;border:1px solid #e2e5e1;border-radius:10px;padding:16px;margin-bottom:16px}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;padding:8px 6px;border-bottom:1px solid #eef0ed;vertical-align:top}th{color:#66706a;font-weight:600}
input,textarea,select,button{font:inherit}input,textarea,select{border:1px solid #cdd3ce;border-radius:8px;padding:8px 10px;width:100%}
textarea{min-height:120px;font-family:ui-monospace,Menlo,monospace;font-size:13px}
label{display:block;font-size:13px;color:#55605a;margin-bottom:4px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(180px,1fr));gap:10px;margin-bottom:12px}
button{background:#24493a;color:#fff;border:0;border-radius:8px;padding:10px 16px;cursor:pointer;font-weight:600}
button.secondary{background:#e7ebe8;color:#24493a}button.small{padding:6px 10px;font-size:13px}
.notice{border-radius:10px;padding:12px 14px;margin-bottom:16px}.ok{background:#e6f4ea;border:1px solid #b7dfc3}.err{background:#fdecec;border:1px solid #f3c0c0}.warn{background:#fff6e0;border:1px solid #f1dc9c}
.badge{display:inline-block;border-radius:99px;padding:2px 8px;font-size:12px;background:#eef0ed;color:#46514b}
.b-wait{background:#fff1d6;color:#8a5a00}.b-proc{background:#e3edff;color:#1f4fa8}.b-ready{background:#e1f3e6;color:#1d6b38}.b-viewed{background:#24493a;color:#fff}.b-gone{background:#eee;color:#888}
.mono{font-family:ui-monospace,Menlo,monospace}.muted{color:#7a847e;font-size:13px}.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.link{word-break:break-all;font-size:13px}
`;

export function Layout(props: { title: string; nav: "orders" | "cards" | "pack" | "cafe24"; staff: string; children: Child }) {
  return (
    <html lang="ko">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <meta name="robots" content="noindex, nofollow" />
        <title>{props.title} · blueclova 영상카드 관리</title>
        <style dangerouslySetInnerHTML={{ __html: css }} />
      </head>
      <body>
        <header>
          <strong>blueclova 영상카드</strong>
          <a href="/admin/orders" class={props.nav === "orders" ? "on" : ""}>주문</a>
          <a href="/admin/cards" class={props.nav === "cards" ? "on" : ""}>QR 스티커</a>
          <a href="/admin/pack" class={props.nav === "pack" ? "on" : ""}>포장 스캔</a>
          <a href="/admin/cafe24" class={props.nav === "cafe24" ? "on" : ""}>카페24 연결</a>
          <span class="me">{props.staff}</span>
        </header>
        <main>{props.children}</main>
      </body>
    </html>
  );
}

export function Notice(props: { kind: "ok" | "err" | "warn"; children: Child }) {
  return <div class={`notice ${props.kind}`}>{props.children}</div>;
}
