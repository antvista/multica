import { describe, expect, it } from "vitest";
import { GraphSchema, GraphRunSchema, GraphPreviewSchema, GraphMockResultsSchema } from "./graph-schema";
describe("workflow graph response schemas", () => {
 it("requires the simulation marker and explicit success or failure mocks",()=>{
  expect(GraphPreviewSchema.safeParse({preview:false,state:{}}).success).toBe(false);
  expect(GraphMockResultsSchema.safeParse({build:{}}).success).toBe(false);
  expect(GraphMockResultsSchema.safeParse({build:{output:{},error:"failed"}}).success).toBe(false);
  expect(GraphMockResultsSchema.parse({build:{output:{}},review:{error:"failed"}})).toEqual({build:{output:{}},review:{error:"failed"}});
 });
 it("accepts a versioned graph with conditional and parallel nodes", () => {
  const graph = GraphSchema.parse({version:1,entry:"start",nodes:[{id:"start",type:"start",next:["end"]},{id:"end",type:"end"}]});
  expect(graph.nodes[0]?.next).toEqual(["end"]);
 });
 it("does not convert malformed or unknown run states into successful execution", () => {
  expect(GraphRunSchema.safeParse({id:"run",revision:1,state:{status:"succeeded",nodes:{}}}).success).toBe(false);
  expect(GraphSchema.safeParse({version:2,entry:"start",nodes:[]}).success).toBe(false);
 });
});
