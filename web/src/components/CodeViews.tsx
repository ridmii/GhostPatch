import React from "react";

const KEYWORDS = new Set([
  "import",
  "from",
  "const",
  "let",
  "var",
  "async",
  "await",
  "if",
  "return",
  "new",
  "true",
  "false",
]);

function highlightLine(line: string, keyPrefix: string): React.ReactNode[] {
  const trimmed = line.trimStart();
  if (trimmed.startsWith("//")) {
    return [<span key={`${keyPrefix}-c`} className="tok-cmt">{line}</span>];
  }
  const nodes: React.ReactNode[] = [];
  const regex = /('(?:\\.|[^'])*'|"(?:\\.|[^"])*"|`(?:\\.|[^`])*`|\b\d+\b|\b[A-Za-z_]\w*\b)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let idx = 0;
  while ((m = regex.exec(line)) !== null) {
    if (m.index > last) nodes.push(line.slice(last, m.index));
    const tok = m[0];
    if (tok.startsWith("'") || tok.startsWith('"') || tok.startsWith("`")) {
      nodes.push(<span key={`${keyPrefix}-${idx++}`} className="tok-str">{tok}</span>);
    } else if (/^\d+$/.test(tok)) {
      nodes.push(<span key={`${keyPrefix}-${idx++}`} className="tok-num">{tok}</span>);
    } else if (KEYWORDS.has(tok)) {
      nodes.push(<span key={`${keyPrefix}-${idx++}`} className="tok-kw">{tok}</span>);
    } else {
      nodes.push(tok);
    }
    last = regex.lastIndex;
  }
  if (last < line.length) nodes.push(line.slice(last));
  return nodes;
}

export function CodeBlock({ code }: { code: string }) {
  const lines = code.replace(/\r\n/g, "\n").split("\n");
  return (
    <pre className="code-block" data-testid="generated-test-code">
      {lines.map((line, i) => (
        <div key={i}>{highlightLine(line, `l${i}`)}</div>
      ))}
    </pre>
  );
}

export function DiffBlock({ diff }: { diff: string }) {
  const lines = diff.replace(/\r\n/g, "\n").split("\n");
  return (
    <div className="diff-block" data-testid="patch-diff">
      {lines.map((line, i) => {
        let cls = "diff-line";
        if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff --git")) cls += " diff-meta";
        else if (line.startsWith("@@")) cls += " diff-hunk";
        else if (line.startsWith("+")) cls += " diff-add";
        else if (line.startsWith("-")) cls += " diff-del";
        return (
          <div key={i} className={cls}>
            {line || " "}
          </div>
        );
      })}
    </div>
  );
}
