'use strict';
/**
 * Reader mode. Mozilla Readability runs in an ISOLATED world of the tab (page scripts can't touch it),
 * the article is converted there into a small allow-listed JSON tree (text + a few tags, http(s) links
 * and images only), and jiv://reader rebuilds it with createElement. No page HTML or script ever runs
 * in the reader page.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

let SRC = null;
function source() {
  if (SRC) return SRC;
  const r = fs.readFileSync(path.join(path.dirname(require.resolve('@mozilla/readability/package.json')), 'Readability.js'), 'utf8');
  SRC = `(function(){var module={exports:{}};${r}\n;var R=module.exports;
var TAGS={P:1,H1:1,H2:1,H3:1,H4:1,H5:1,H6:1,UL:1,OL:1,LI:1,BLOCKQUOTE:1,PRE:1,CODE:1,EM:1,I:1,STRONG:1,B:1,A:1,IMG:1,FIGURE:1,FIGCAPTION:1,BR:1,HR:1,TABLE:1,THEAD:1,TBODY:1,TR:1,TD:1,TH:1,SUB:1,SUP:1,SPAN:1,DIV:1,SECTION:1,ARTICLE:1};
var n=0;function conv(node,depth){if(n++>20000||depth>40)return null;if(node.nodeType===3)return node.nodeValue;if(node.nodeType!==1)return null;var t=node.tagName;var kids=[];for(var c=node.firstChild;c;c=c.nextSibling){var k=conv(c,depth+1);if(k!=null&&k!=='')kids.push(k);}
if(!TAGS[t])return kids.length?{t:'SPAN',c:kids}:null;var o={t:t,c:kids};if(t==='A'){var h=node.href||'';if(/^https?:/i.test(h))o.href=h;}if(t==='IMG'){var s=node.currentSrc||node.src||'';if(!/^https?:/i.test(s))return null;o.src=s;o.alt=(node.getAttribute('alt')||'').slice(0,300);}return o;}
var art=null;try{art=new R(document.cloneNode(true),{charThreshold:300}).parse();}catch(e){return {error:String(e&&e.message||e)};}
if(!art||!art.content)return {error:'This page does not look like an article.'};
var doc=new DOMParser().parseFromString('<div>'+art.content+'</div>','text/html');var tree=conv(doc.body.firstChild,0);
return {title:String(art.title||document.title||'').slice(0,500),byline:String(art.byline||'').slice(0,300),siteName:String(art.siteName||location.hostname).slice(0,200),url:location.href,lang:document.documentElement.lang||'',tree:tree,length:art.length||0};})()`;
  return SRC;
}

function createReader() {
  const store = new Map();
  return {
    async extract(wc) {
      const r = await wc.executeJavaScriptInIsolatedWorld(1999, [{ code: source() }], false);
      if (!r || r.error) return { error: (r && r.error) || 'Reader mode is not available for this page.' };
      const id = crypto.randomBytes(8).toString('hex');
      store.set(id, r);
      if (store.size > 20) store.delete(store.keys().next().value);
      return { id, title: r.title };
    },
    get(id) { return store.get(String(id)) || null; },
  };
}
module.exports = { createReader };
