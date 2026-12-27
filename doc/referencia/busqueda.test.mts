import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { buildQuery, acceptMetadata, nextOffset } from "./busqueda.mts"
import type { Search, Metadata, Scope } from "./busqueda.mts"

const scope: Scope = { siteUrl: "https://contoso.sharepoint.com/sites/TI", siteId: "s1", drives: new Set(["d1"]) }
const expected = { driveId: "d1", itemId: "f1" }
const doc: Metadata = {
  id: "f1", name: "Manual.pdf", file: {}, parentReference: { driveId: "d1", siteId: "s1" },
  webUrl: scope.siteUrl + "/Documentos/Manual.pdf"
}
const query: Search = { mode:"filename", terms:["desarrollo","software"], types:["pdf","docx"] }
const build = (q: Search) => buildQuery(q,scope.siteUrl).requests[0].query.queryString
const check = (patch: Partial<Metadata>) => acceptMetadata(scope,expected,{...doc,...patch})

test("La consulta de ejemplo coincide con el JSON enviado a Graph", () => {
  const sample = JSON.parse(readFileSync(new URL("../ejemplos/busqueda.graph.json",import.meta.url),"utf8"))
  assert.deepEqual(buildQuery(query,scope.siteUrl),sample)
})
test("Frase con tilde y caracteres Unicode normalizados", () => {
  assert.ok(build({mode:"phrase",terms:["adquisicio\u0301n  de software"]}).includes('"adquisición de software"'))
})
test("Contenido usa literales sin exigir el nombre del archivo", () => {
  assert.ok(build({...query,mode:"content"}).startsWith('("desarrollo" AND "software")'))
})
test("Rechaza operadores, comillas, comodines y controles no admitidos", () => {
  for (const term of ['a" OR Path:"https://example.com', "*", "a\nb", "a\n","FileName:x", "   ", "a".repeat(81)]) {
    assert.throws(() => build({...query,terms:[term]}))
  }
})
test("No permite rutas externas, OneDrive ni filtros arbitrarios", () => {
  for (const path of ["http://contoso.sharepoint.com/sites/TI","https://externo.invalid/sites/TI","https://contoso-my.sharepoint.com/sites/TI",scope.siteUrl+"?x=1"]) {
    assert.throws(() => buildQuery(query,path))
  }
  assert.throws(() => build({...query,kql:"*"} as Search))
})
test("Rechaza tipos no permitidos y frases ambiguas", () => {
  assert.throws(() => build({...query,types:["exe"]}))
  assert.throws(() => build({...query,types:[]}))
  assert.throws(() => build({...query,mode:"phrase"}))
})
test("Metadata coherente pasa el prefiltro", () => assert.ok(check({})))
test("El sitio TI no incluye TIC ni una ruta externa", () => {
  for (const webUrl of [doc.webUrl.replace("/TI/","/TIC/"),doc.webUrl.replace("contoso.", "externo."),doc.webUrl.replace("https:", "http:"),doc.webUrl+"?token=x",scope.siteUrl+"/%2Ffuera/f.pdf"]) {
    assert.equal(check({webUrl}),false)
  }
})
test("Un ID, un sitio o una biblioteca distintos bloquean la respuesta", () => {
  assert.equal(check({id:"f2"}),false)
  assert.equal(check({parentReference:{driveId:"d2"}}),false)
  assert.equal(check({parentReference:{driveId:"d1",siteId:"s2"}}),false)
  assert.equal(acceptMetadata({...scope,drives:new Set()},expected,doc),false)
})
test("Excluye accesos directos, archivos no admitidos y carpetas", () => {
  assert.equal(check({remoteItem:{}}),false)
  assert.equal(check({file:undefined,folder:{}}),false)
  assert.equal(check({name:"Manual.pdf.exe"}),false)
})
test("Avanza por el tamaño solicitado y respeta el máximo de páginas", () => {
  const page = {from:0,size:25,maxPages:4,more:true}
  assert.deepEqual(nextOffset(page),{coverage:"partial",from:25})
  assert.deepEqual(nextOffset({...page,from:75}),{coverage:"partial",from:null})
  assert.deepEqual(nextOffset({...page,more:false}),{coverage:"complete_for_query",from:null})
})
test("Impide offsets y tamaños fuera del contrato", () => {
  for(const [from,size] of [[-1,25],[1,25],[0,0],[0,100]]) {
    assert.throws(() => buildQuery(query,scope.siteUrl,from,size))
  }
})

