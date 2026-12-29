import test from "node:test";
import assert from "node:assert/strict";
import { readLocalConfig } from "../apps/api/src/local-config.ts";
test("engineering runner accepts only local PostgreSQL and bounded local port",()=>{
  assert.equal(readLocalConfig({DATABASE_URL:"postgresql://test@127.0.0.1/test",APP_ORIGIN:"https://connect.example.test"}).port,8080);
  for(const url of ["postgresql://test@external.example/test","postgresql://test@localhost/test?host=external.example","not a url"]){
    assert.throws(()=>readLocalConfig({DATABASE_URL:url,APP_ORIGIN:"https://connect.example.test"}));
  }
  assert.throws(()=>readLocalConfig({DATABASE_URL:"postgresql://test@localhost/test",APP_ORIGIN:"https://connect.example.test",API_PORT:"80"}));
});
