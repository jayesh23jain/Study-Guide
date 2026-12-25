/**
 * Babel AST instrumenter for Phase 3 Dry Run.
 *
 * Accepts a lazy-loaded `@babel/standalone` instance so Babel is NEVER bundled
 * into the initial page load (it loads inside dryRun.worker.js only when the
 * user first clicks "Dry run").
 *
 * Injects:
 * - __enter(fnName, line, getArgs) / __exit() around every function body to
 *   track the live call stack and each recursive call's arguments.
 * - __trace(line, getVars, hasReturn, returnValue) after variable declarations
 *   and expressions, before conditionals, at loop iterations, and on returns.
 */

function extractBindingNames(node, out = []) {
  if (!node) return out;
  switch (node.type) {
    case 'Identifier':
      out.push(node.name);
      break;
    case 'AssignmentPattern':
      extractBindingNames(node.left, out);
      break;
    case 'RestElement':
      extractBindingNames(node.argument, out);
      break;
    case 'ArrayPattern':
      for (const elem of node.elements || []) {
        if (elem) extractBindingNames(elem, out);
      }
      break;
    case 'ObjectPattern':
      for (const prop of node.properties || []) {
        if (prop.type === 'RestElement') {
          extractBindingNames(prop.argument, out);
        } else if (prop.value) {
          extractBindingNames(prop.value, out);
        }
      }
      break;
    default:
      break;
  }
  return out;
}

function getFunctionName(path) {
  const { node, parent } = path;
  if (node.id?.name) return node.id.name;
  if (parent?.type === 'VariableDeclarator' && parent.id?.type === 'Identifier') {
    return parent.id.name;
  }
  if (parent?.type === 'AssignmentExpression' && parent.left?.type === 'Identifier') {
    return parent.left.name;
  }
  if (parent?.type === 'ObjectProperty' && parent.key?.type === 'Identifier') {
    return parent.key.name;
  }
  return 'anonymous';
}

function markInternal(node) {
  if (node && typeof node === 'object') {
    node.__dryRunInternal = true;
  }
  return node;
}

/**
 * Instruments JavaScript source code using the provided `@babel/standalone` module.
 */
export function instrumentCode(Babel, sourceCode) {
  let retCounter = 0;

  const dryRunPlugin = ({ types: t }) => {
    // Builds: () => { const __s = {}; try { __s["a"] = a; } catch {} return __s; }
    // Using try/catch per identifier avoids TDZ ReferenceErrors if a user shadows a variable.
    function buildSnapshotArrow(varNames) {
      const snapId = t.identifier('__s');
      const stmts = [
        markInternal(
          t.variableDeclaration('const', [
            t.variableDeclarator(snapId, t.objectExpression([])),
          ])
        ),
      ];

      for (const name of varNames) {
        if (name.startsWith('__dry')) continue;
        const assign = t.expressionStatement(
          t.assignmentExpression(
            '=',
            t.memberExpression(snapId, t.stringLiteral(name), true),
            t.identifier(name)
          )
        );
        stmts.push(
          markInternal(
            t.tryStatement(
              t.blockStatement([assign]),
              t.catchClause(null, t.blockStatement([]))
            )
          )
        );
      }

      stmts.push(markInternal(t.returnStatement(snapId)));
      return markInternal(t.arrowFunctionExpression([], t.blockStatement(stmts)));
    }

    function buildTraceCall(line, varNames, hasReturn = false, returnExpr = null) {
      const args = [
        t.numericLiteral(line || 1),
        buildSnapshotArrow(varNames),
      ];
      if (hasReturn) {
        args.push(t.booleanLiteral(true));
        args.push(returnExpr || t.identifier('undefined'));
      }
      return markInternal(
        t.expressionStatement(t.callExpression(t.identifier('__trace'), args))
      );
    }

    function ensureBlock(stmt) {
      if (!stmt) return t.blockStatement([]);
      if (stmt.type === 'BlockStatement') return stmt;
      return t.blockStatement([stmt]);
    }

    function instrumentBlock(blockNode, outerVars) {
      if (!blockNode || blockNode.__dryRunInternal) return;
      const scopeVars = new Set(outerVars);
      const nextBody = [];

      for (const stmt of blockNode.body || []) {
        if (!stmt || stmt.__dryRunInternal) {
          nextBody.push(stmt);
          continue;
        }

        const line = stmt.loc?.start?.line || 1;

        if (stmt.type === 'FunctionDeclaration') {
          if (stmt.id?.name) scopeVars.add(stmt.id.name);
          nextBody.push(stmt);
          continue;
        }

        if (stmt.type === 'VariableDeclaration') {
          nextBody.push(stmt);
          for (const decl of stmt.declarations || []) {
            for (const name of extractBindingNames(decl.id)) {
              scopeVars.add(name);
            }
          }
          // Skip tracing pure function expression declarations like `const helper = () => {}`
          const isOnlyFunctionDef = (stmt.declarations || []).every(
            (d) =>
              d.init &&
              (d.init.type === 'ArrowFunctionExpression' ||
                d.init.type === 'FunctionExpression')
          );
          if (!isOnlyFunctionDef) {
            nextBody.push(buildTraceCall(line, Array.from(scopeVars)));
          }
          continue;
        }

        if (stmt.type === 'ReturnStatement') {
          if (stmt.argument) {
            const retId = t.identifier(`__dryRet_${++retCounter}`);
            nextBody.push(
              markInternal(
                t.variableDeclaration('const', [
                  t.variableDeclarator(retId, stmt.argument),
                ])
              )
            );
            nextBody.push(
              buildTraceCall(line, Array.from(scopeVars), true, retId)
            );
            nextBody.push(markInternal(t.returnStatement(retId)));
          } else {
            nextBody.push(
              buildTraceCall(
                line,
                Array.from(scopeVars),
                true,
                t.identifier('undefined')
              )
            );
            nextBody.push(markInternal(t.returnStatement(null)));
          }
          continue;
        }

        if (stmt.type === 'IfStatement') {
          nextBody.push(buildTraceCall(line, Array.from(scopeVars)));
          stmt.consequent = ensureBlock(stmt.consequent);
          instrumentBlock(stmt.consequent, scopeVars);
          if (stmt.alternate) {
            if (stmt.alternate.type === 'IfStatement') {
              // Wrap else-if in a block so it also gets traced cleanly
              stmt.alternate = t.blockStatement([stmt.alternate]);
              instrumentBlock(stmt.alternate, scopeVars);
            } else {
              stmt.alternate = ensureBlock(stmt.alternate);
              instrumentBlock(stmt.alternate, scopeVars);
            }
          }
          nextBody.push(stmt);
          continue;
        }

        if (stmt.type === 'ForStatement') {
          const loopVars = new Set(scopeVars);
          if (stmt.init?.type === 'VariableDeclaration') {
            for (const decl of stmt.init.declarations || []) {
              for (const name of extractBindingNames(decl.id)) {
                loopVars.add(name);
              }
            }
          }
          stmt.body = ensureBlock(stmt.body);
          instrumentBlock(stmt.body, loopVars);
          stmt.body.body.unshift(buildTraceCall(line, Array.from(loopVars)));
          nextBody.push(stmt);
          continue;
        }

        if (stmt.type === 'ForOfStatement' || stmt.type === 'ForInStatement') {
          const loopVars = new Set(scopeVars);
          if (stmt.left?.type === 'VariableDeclaration') {
            for (const decl of stmt.left.declarations || []) {
              for (const name of extractBindingNames(decl.id)) {
                loopVars.add(name);
              }
            }
          } else if (stmt.left) {
            for (const name of extractBindingNames(stmt.left)) {
              loopVars.add(name);
            }
          }
          stmt.body = ensureBlock(stmt.body);
          instrumentBlock(stmt.body, loopVars);
          stmt.body.body.unshift(buildTraceCall(line, Array.from(loopVars)));
          nextBody.push(stmt);
          continue;
        }

        if (stmt.type === 'WhileStatement' || stmt.type === 'DoWhileStatement') {
          stmt.body = ensureBlock(stmt.body);
          instrumentBlock(stmt.body, scopeVars);
          stmt.body.body.unshift(buildTraceCall(line, Array.from(scopeVars)));
          nextBody.push(stmt);
          continue;
        }

        if (stmt.type === 'BlockStatement') {
          instrumentBlock(stmt, scopeVars);
          nextBody.push(stmt);
          continue;
        }

        if (stmt.type === 'TryStatement') {
          instrumentBlock(stmt.block, scopeVars);
          if (stmt.handler) {
            const catchVars = new Set(scopeVars);
            if (stmt.handler.param) {
              for (const name of extractBindingNames(stmt.handler.param)) {
                catchVars.add(name);
              }
            }
            instrumentBlock(stmt.handler.body, catchVars);
          }
          if (stmt.finalizer) {
            instrumentBlock(stmt.finalizer, scopeVars);
          }
          nextBody.push(stmt);
          continue;
        }

        if (stmt.type === 'SwitchStatement') {
          nextBody.push(buildTraceCall(line, Array.from(scopeVars)));
          for (const c of stmt.cases || []) {
            const wrapper = t.blockStatement(c.consequent || []);
            instrumentBlock(wrapper, scopeVars);
            c.consequent = wrapper.body;
          }
          nextBody.push(stmt);
          continue;
        }

        // Expression statements (assignments, map.set, stack.push, i++, console.log, etc.)
        nextBody.push(stmt);
        nextBody.push(buildTraceCall(line, Array.from(scopeVars)));
      }

      blockNode.body = nextBody;
      markInternal(blockNode);
    }

    function instrumentFunction(path) {
      if (path.node.__dryRunInternal) return;
      markInternal(path.node);

      const fnName = getFunctionName(path);
      const entryLine = path.node.loc?.start?.line || 1;
      const paramNames = [];
      for (const param of path.node.params || []) {
        extractBindingNames(param, paramNames);
      }

      // Convert concise arrow body `x => x * 2` into `{ return x * 2; }`
      if (path.node.body.type !== 'BlockStatement') {
        const retStmt = t.returnStatement(path.node.body);
        retStmt.loc = path.node.body.loc || path.node.loc;
        path.node.body = t.blockStatement([retStmt]);
      }

      instrumentBlock(path.node.body, new Set(paramNames));

      // Wrap function body in __enter(...) / try { ... } finally { __exit(); }
      // so recursive & helper call frames are always balanced.
      const enterCall = markInternal(
        t.expressionStatement(
          t.callExpression(t.identifier('__enter'), [
            t.stringLiteral(fnName),
            t.numericLiteral(entryLine),
            buildSnapshotArrow(paramNames),
          ])
        )
      );

      const exitCall = markInternal(
        t.expressionStatement(
          t.callExpression(t.identifier('__exit'), [])
        )
      );

      const entryTrace = buildTraceCall(entryLine, paramNames);
      const originalStmts = path.node.body.body;

      const wrappedTry = markInternal(
        t.tryStatement(
          markInternal(t.blockStatement([entryTrace, ...originalStmts])),
          null,
          markInternal(t.blockStatement([exitCall]))
        )
      );

      path.node.body = markInternal(t.blockStatement([enterCall, wrappedTry]));
    }

    return {
      visitor: {
        FunctionDeclaration: instrumentFunction,
        FunctionExpression: instrumentFunction,
        ArrowFunctionExpression: instrumentFunction,
      },
    };
  };

  const transformed = Babel.transform(sourceCode, {
    filename: 'solution.js',
    plugins: [dryRunPlugin],
    compact: false,
    retainLines: false,
  });

  return transformed.code;
}
