/**
 * className 표현을 클래스 문자열로 푸는 파서 — `check:contrast` 와 `check:design-system` 이 함께 쓴다.
 *
 * 🔴 두 벌 두지 않는다. 한쪽만 고쳐지면 같은 버튼을 두 검사가 다르게 읽는다.
 */
import ts from 'typescript'

/**
 * className 표현 하나를 { common, branches } 로 푼다.
 *
 *   common    조건 없이 항상 붙는 클래스
 *   branches  조건부로 갈리는 클래스 (각각 common 과 합쳐 하나의 단위가 된다)
 *
 * 정적 const 를 참조하면(`className={CTA_CLASS}`) 그 initializer 를 따라간다.
 * 끝내 못 푼 조각(props · 맵 조회 · `&&` 등)은 빈 문자열이 되고 `onUnresolved` 로 알린다 —
 * 부르는 쪽이 「없다」와 「못 읽었다」를 가를 수 있게.
 */
export function resolveClasses(node, consts, depth = 0, onUnresolved = () => {}) {
  const empty = { common: '', branches: [] }
  if (!node) return empty
  const unresolved = () => {
    onUnresolved(node)
    return empty
  }
  if (depth > 6) return unresolved()
  const sub = (child) => resolveClasses(child, consts, depth + 1, onUnresolved)
  const merge = (a, b) => ({
    common: `${a.common} ${b.common}`,
    branches: [...a.branches, ...b.branches],
  })
  switch (node.kind) {
    case ts.SyntaxKind.StringLiteral:
    case ts.SyntaxKind.NoSubstitutionTemplateLiteral:
      return { common: node.text ?? '', branches: [] }
    case ts.SyntaxKind.JsxExpression:
      return sub(node.expression)
    case ts.SyntaxKind.ParenthesizedExpression:
      return sub(node.expression)
    case ts.SyntaxKind.TemplateExpression: {
      let out = { common: node.head.text ?? '', branches: [] }
      for (const span of node.templateSpans) {
        out = merge(out, sub(span.expression))
        out = merge(out, { common: span.literal.text ?? '', branches: [] })
      }
      return out
    }
    case ts.SyntaxKind.BinaryExpression:
      if (node.operatorToken.kind !== ts.SyntaxKind.PlusToken) return unresolved()
      return merge(sub(node.left), sub(node.right))
    case ts.SyntaxKind.ConditionalExpression: {
      // 두 분기를 각각 하나의 갈래로 남긴다 — 공통과는 나중에 합쳐진다
      const flat = (r) => (r.branches.length ? r.branches.map((b) => `${r.common} ${b}`) : [r.common])
      return {
        common: '',
        branches: [...flat(sub(node.whenTrue)), ...flat(sub(node.whenFalse))],
      }
    }
    case ts.SyntaxKind.CallExpression: {
      const name = node.expression.getText?.() ?? ''
      if (!/^(cn|clsx|classNames|twMerge)$/.test(name)) return unresolved()
      let out = empty
      for (const arg of node.arguments) out = merge(out, sub(arg))
      return out
    }
    case ts.SyntaxKind.NullKeyword:
    case ts.SyntaxKind.FalseKeyword:
      return empty // 클래스가 없다는 뜻이다 — 못 읽은 것이 아니다
    case ts.SyntaxKind.Identifier: {
      if (node.text === 'undefined') return empty
      const init = consts.get(node.text)
      return init ? sub(init) : unresolved()
    }
    default:
      return unresolved()
  }
}

/** { common, branches } 를 실제 검사 단위 문자열 배열로 편다 */
export function toUnits(r) {
  return r.branches.length ? r.branches.map((b) => `${r.common} ${b}`) : [r.common]
}

export function parse(rel, text) {
  return ts.createSourceFile(
    rel, text, ts.ScriptTarget.Latest, true,
    rel.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
}

/** 파일 안 정적 const 사전 — className 이 참조할 수 있다 */
export function collectConsts(sf) {
  const consts = new Map()
  const collect = (n) => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
      consts.set(n.name.text, n.initializer)
    }
    ts.forEachChild(n, collect)
  }
  collect(sf)
  return consts
}
