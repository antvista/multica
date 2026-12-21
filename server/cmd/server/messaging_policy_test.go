package main

import (
	"go/ast"
	"go/parser"
	"go/token"
	"testing"
)

func TestRetiredChannelStartupWiringIsPolicyGated(t *testing.T) {
	f, err := parser.ParseFile(token.NewFileSet(), "router.go", nil, 0)
	if err != nil {
		t.Fatal(err)
	}
	gated := map[string]bool{}
	ast.Inspect(f, func(n ast.Node) bool {
		statement, ok := n.(*ast.IfStmt)
		if !ok {
			return true
		}
		hasPolicy := false
		ast.Inspect(statement.Cond, func(expression ast.Node) bool {
			call, ok := expression.(*ast.CallExpr)
			if ok {
				selector, ok := call.Fun.(*ast.SelectorExpr)
				if ok && selector.Sel.Name == "MessagingEnabled" {
					hasPolicy = true
				}
			}
			return true
		})
		if !hasPolicy {
			return true
		}
		ast.Inspect(statement.Body, func(child ast.Node) bool {
			c, ok := child.(*ast.CallExpr)
			if !ok {
				return true
			}
			s, ok := c.Fun.(*ast.SelectorExpr)
			if ok {
				gated[s.Sel.Name] = true
			}
			return true
		})
		return true
	})
	for _, name := range []string{"RegisterSlack", "RegisterTelegram", "RegisterFeishu", "RegisterDingTalk", "RegisterWecom", "NewSlackResolverSet", "NewTelegramResolverSet", "NewOutbound", "NewTypingIndicatorManager"} {
		if !gated[name] {
			t.Errorf("retired runtime wiring %s is not policy gated", name)
		}
	}
}
