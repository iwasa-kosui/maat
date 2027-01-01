const KEYWORDS = ["TSStringKeyword", "TSNumberKeyword", "TSBooleanKeyword", "TSBigIntKeyword"];
const WRAPPERS = new Set(["String", "Number", "Boolean", "BigInt"]);

const indexes = (node) => node.parent?.type === "TSIndexedAccessType" && node.parent.indexType.range[0] === node.range[0];

function definesBrand(node) {
  const args = node.parent;
  if (args?.type !== "TSTypeParameterInstantiation" || args.params[0]?.range[0] !== node.range[0]) return false;
  return args.parent?.type === "TSTypeReference" && args.parent.typeName.name === "Brand";
}

const noPrimitiveType = {
  create(context) {
    const report = (node) => context.report({ node, message: "domain の型注釈にはプリミティブ型ではなく Branded Type を指定します" });
    const visitors = Object.fromEntries(KEYWORDS.map((type) => [type, (node) => definesBrand(node) || indexes(node) || report(node)]));
    visitors.TSTypeReference = (node) => WRAPPERS.has(node.typeName.name) && report(node);
    return visitors;
  },
};

const noTypeAssertion = {
  create(context) {
    const check = (node) => {
      const target = node.typeAnnotation;
      if (target.type === "TSTypeReference" && target.typeName.name === "const") return;
      context.report({ node, message: "domain の外では型アサーションを使えません" });
    };
    return {
      TSAsExpression: check,
      TSTypeAssertion: check,
      TSTypePredicate: (node) => context.report({ node, message: "domain の外では型述語を定義できません" }),
    };
  },
};

const noObjectSpread = {
  create(context) {
    const report = (node) => context.report({ node, message: "domain の外では状態を展開やコピーで作れません。コンパニオンオブジェクトの関数を呼びます" });
    return {
      SpreadElement: (node) => node.parent.type === "ObjectExpression" && report(node),
      MemberExpression: (node) => node.object.name === "Object" && node.property.name === "assign" && report(node),
    };
  },
};

const noDynamicImport = {
  create(context) {
    const report = (node) => context.report({ node, message: "domain では動的 import と import 型を使えません" });
    return { ImportExpression: report, TSImportType: report };
  },
};

export default {
  meta: { name: "maat" },
  rules: {
    "no-primitive-type": noPrimitiveType,
    "no-type-assertion": noTypeAssertion,
    "no-object-spread": noObjectSpread,
    "no-dynamic-import": noDynamicImport,
  },
};
