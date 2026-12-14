// "Sign in with ..." through a running login server and a pretend provider.
//
//   node --import sack.vfs/import tests/providers.test.mjs
//
// Starts the login server as a child process in a temporary folder under tests/, on a
// temporary sqlite file, pointed at itself.  A small HTTP server in this process plays
// the provider (authorize + token).  The test plays the browser: the page's socket, and
// the popup's trip to the provider and back to /auth/callback.

import {sack} from "sack.vfs"
import assert from "node:assert/strict"
import path from "node:path"
import fs from "node:fs"
import http from "node:http"
import {randomBytes, generateKeyPairSync, sign} from "node:crypto"
import {spawn} from "node:child_process"
import {fileURLToPath} from "node:url"

const JSOX = sack.JSOX;
const here = path.dirname( fileURLToPath( import.meta.url ) );
const port = 17600 + ( process.pid % 1000 );
const fakePort = port + 1000;
const own = "http://localhost:" + port;
const fake = "http://localhost:" + fakePort;

// ---- the pretend provider -------------------------------------------------------
// who "signs in" next, and how the provider misbehaves, are set by the tests
const provider = { who:{ sub:"1001", email:"ann@example.test", email_verified:true, name:"Ann Example" }
	, badNonce:false, badAudience:false, codes:new Map() };
const b64 = ( o )=>Buffer.from( JSON.stringify( o ) ).toString( "base64url" );
// the key the pretend provider signs directly handed identities with, and one it does not publish
const signing = generateKeyPairSync( "rsa", { modulusLength:2048 } ), stranger = generateKeyPairSync( "rsa", { modulusLength:2048 } );
function signed( claims, key ) {
	const body = b64( { alg:"RS256", kid:"k1", typ:"JWT" } ) + "." + b64( claims );
	return body + "." + sign( "RSA-SHA256", Buffer.from( body ), key.privateKey ).toString( "base64url" );
}
const fakeServer = http.createServer( ( req, res )=>{
	const url = new URL( req.url, fake );
	if( url.pathname === "/jwks" ) {
		res.writeHead( 200, { "Content-Type":"application/json" } );
		return res.end( JSON.stringify( { keys:[ Object.assign( signing.publicKey.export( { format:"jwk" } ), { kid:"k1", alg:"RS256", use:"sig" } ) ] } ) );
	}
	if( url.pathname === "/authorize" && url.searchParams.get( "response_type" ) === "id_token" ) {
		// no code to trade: the signed identity goes back after the #
		const claims = Object.assign( { iss:fake, aud:url.searchParams.get( "client_id" ), nonce:url.searchParams.get( "nonce" )
			, exp:Math.floor( Date.now() / 1000 ) + 300 }, provider.who );
		const back = url.searchParams.get( "redirect_uri" ) + "#" + new URLSearchParams( {
			state:url.searchParams.get( "state" ), id_token:signed( claims, provider.forged ? stranger : signing ) } );
		res.writeHead( 302, { Location:back } );
		return res.end();
	}
	if( url.pathname === "/authorize" ) {
		const code = "code-" + Math.random().toString( 36 ).slice( 2 );
		provider.codes.set( code, { nonce:url.searchParams.get( "nonce" ), client:url.searchParams.get( "client_id" ), who:provider.who } );
		const back = new URL( url.searchParams.get( "redirect_uri" ) );
		back.searchParams.set( "code", code );
		back.searchParams.set( "state", url.searchParams.get( "state" ) );
		res.writeHead( 302, { Location:back.href } );
		return res.end();
	}
	if( url.pathname === "/token" ) {
		let body = "";
		req.on( "data", ( d )=>body += d );
		req.on( "end", ()=>{
			const form = new URLSearchParams( body );
			const c = provider.codes.get( form.get( "code" ) );
			provider.codes.delete( form.get( "code" ) );
			if( !c || form.get( "client_secret" ) !== "fake-secret" || !form.get( "code_verifier" ) ) {
				res.writeHead( 400, { "Content-Type":"application/json" } );
				return res.end( '{"error":"invalid_grant"}' );
			}
			const claims = Object.assign( { iss:fake, aud:provider.badAudience ? "someone-else" : c.client
				, nonce:provider.badNonce ? "wrong" : c.nonce, exp:Math.floor( Date.now() / 1000 ) + 300 }, c.who );
			res.writeHead( 200, { "Content-Type":"application/json" } );
			res.end( JSON.stringify( { access_token:"at", id_token:b64( { alg:"none" } ) + "." + b64( claims ) + ".sig" } ) );
		} );
		return;
	}
	res.writeHead( 404 ); res.end();
} );
await new Promise( ( r )=>fakeServer.listen( fakePort, r ) );

// ---- the login server -----------------------------------------------------------
const work = fs.mkdtempSync( path.join( here, ".tmp-providers-test-" ) );
fs.mkdirSync( path.join( work, "fs" ) );
for( const f of [ "service.jsox", "service.badges.jsox" ] ) fs.copyFileSync( path.join( here, "..", f ), path.join( work, f ) );
const endpoints = { authorize:fake + "/authorize", token:fake + "/token", issuer:fake };
fs.writeFileSync( path.join( work, "config.jsox" ), JSOX.stringify( { allowGuestServices:false, providers:{
	  fake:   Object.assign( { label:"Fake", clientId:"fake-client", clientSecret:"fake-secret" }, endpoints )
	, closed: Object.assign( { label:"Closed", clientId:"fake-client", clientSecret:"fake-secret", create:false }, endpoints )
	, off:    Object.assign( { label:"Off", clientId:"fake-client", clientSecret:"fake-secret", enabled:false }, endpoints )
	, open:   { label:"Open", clientId:"fake-client", authorize:fake + "/authorize", issuer:fake, jwks:fake + "/jwks" } // no secret
	, yahoo: { } // known provider with no client id: not offered
} } ) + "\n" );

const server = spawn( process.execPath
	, [ "--import", import.meta.resolve( "sack.vfs/import" ), path.join( here, "..", "server", "userDbServer.mjs" ) ]
	, { cwd:work, env:Object.assign( {}, process.env, { DSN:path.join( work, "test.db" ), PORT:String( port ), LOGIN_PORT:String( port )
		, LOGIN_TOWERS:JSON.stringify( [ "ws://localhost:" + port + "/" ] ) } ) } );
let serverLog = "";
server.stdout.on( "data", ( d )=>serverLog += d );
server.stderr.on( "data", ( d )=>serverLog += d );
let finishing = false;
server.on( "exit", ( code )=>{ if( !finishing ) { console.log( "FAIL - login server exited", code, "\n" + serverLog.slice( -3000 ) ); done( 1 ); } } );

const sockets = [];
function done( code ) {
	finishing = true;
	for( const s of sockets ) try { s.ws.close(); } catch( err ) {}
	try { fakeServer.close(); } catch( err ) {}
	try { server.kill(); } catch( err ) {}
	setTimeout( ()=>{ try { fs.rmSync( work, { recursive:true, force:true } ); } catch( err ) {} process.exit( code ); }, 300 );
}
const giveUp = setTimeout( ()=>{ console.log( "FAIL - timed out\n---- server log tail ----\n" + serverLog.slice( -3000 ) ); done( 1 ); }, 60000 );

// A bare websocket client: the built-in ones cannot say which page (Origin) they are on.
function rawSocket( protocol, origin ) {
	return new Promise( ( res, rej )=>{
		const headers = { Connection:"Upgrade", Upgrade:"websocket", "Sec-WebSocket-Version":"13"
			, "Sec-WebSocket-Key":randomBytes( 16 ).toString( "base64" ), "Sec-WebSocket-Protocol":protocol };
		if( origin ) headers.Origin = origin;
		const req = http.request( { host:"localhost", port, path:"/", headers } );
		req.on( "error", rej );
		req.on( "response", ()=>rej( new Error( "not accepted" ) ) );
		req.on( "upgrade", ( r, socket, head )=>{
			const ws = { onmessage:null
				, send( text ) {
					const data = Buffer.from( text ), mask = randomBytes( 4 );
					const len = data.length < 126 ? Buffer.from( [ 0x81, 0x80 | data.length ] )
						: data.length < 65536 ? Buffer.from( [ 0x81, 0x80 | 126, data.length >> 8, data.length & 255 ] )
						: Buffer.concat( [ Buffer.from( [ 0x81, 0x80 | 127, 0, 0, 0, 0 ] ), Buffer.from( [ data.length >>> 24, ( data.length >> 16 ) & 255, ( data.length >> 8 ) & 255, data.length & 255 ] ) ] );
					const out = Buffer.from( data );
					for( let i = 0; i < out.length; i++ ) out[i] ^= mask[i & 3];
					socket.write( Buffer.concat( [ len, mask, out ] ) );
				}
				, close() { socket.destroy(); } };
			let buf = head || Buffer.alloc( 0 ), parts = [];
			const read = ()=>{
				for(;;) {
					if( buf.length < 2 ) return;
					let len = buf[1] & 127, at = 2;
					if( len === 126 ) { if( buf.length < 4 ) return; len = buf.readUInt16BE( 2 ); at = 4; }
					else if( len === 127 ) { if( buf.length < 10 ) return; len = Number( buf.readBigUInt64BE( 2 ) ); at = 10; }
					if( buf.length < at + len ) return;
					const fin = buf[0] & 0x80, op = buf[0] & 15, body = buf.subarray( at, at + len );
					buf = buf.subarray( at + len );
					if( op === 8 ) return socket.destroy();
					if( op > 2 ) continue; // ping/pong
					parts.push( body );
					if( fin ) { const text = Buffer.concat( parts ).toString( "utf8" ); parts = []; if( ws.onmessage ) ws.onmessage( text ); }
				}
			};
			socket.on( "data", ( d )=>{ buf = Buffer.concat( [ buf, d ] ); read(); } );
			socket.on( "error", ()=>{} );
			res( ws );
			setImmediate( read );
		} );
		req.end();
	} );
}

// a page's socket; `origin` is the page it is on, as a browser would say
let nextId = 1;
async function connect( protocol, origin ) {
	const ws = await rawSocket( protocol, origin );
	const sock = { ws, got:[], waits:[]
		, send( m ) { ws.send( "string" === typeof m ? m : JSOX.stringify( m ) ); }
		, next( match ) {
			const i = sock.got.findIndex( match );
			if( i >= 0 ) return Promise.resolve( sock.got.splice( i, 1 )[0] );
			return new Promise( ( r )=>sock.waits.push( { match, r } ) );
		}
		// send with an id, resolve with the reply that carries it
		, ask( m ) { m.id = "t" + ( nextId++ ); sock.send( m ); return sock.next( ( r )=>r.id === m.id ); } };
	ws.onmessage = ( text )=>{
		const msg = JSOX.parse( text );
		if( msg.op === "addMethod" ) return;
		const i = sock.waits.findIndex( ( w )=>w.match( msg ) );
		if( i >= 0 ) sock.waits.splice( i, 1 )[0].r( msg ); else sock.got.push( msg );
	};
	sockets.push( sock );
	return sock;
}
async function connectWhenUp( protocol, origin ) {
	for( let n = 0; n < 80; n++ ) {
		try { return await connect( protocol, origin ); } catch( err ) { await new Promise( ( r )=>setTimeout( r, 250 ) ); }
	}
	throw new Error( "login server never came up" );
}

// the popup: to the provider, back to the login server; returns the page it ends on
async function popup( url ) {
	const there = await fetch( url, { redirect:"manual" } );
	assert.equal( there.status, 302, "the provider sends the popup back" );
	let back = there.headers.get( "location" );
	if( back.startsWith( own + "/auth/callback#" ) ) {
		// what a browser does: load the page (the part after # stays behind), which sends itself on with it as a query
		const relay = await ( await fetch( back.split( "#" )[0] ) ).text();
		assert.ok( relay.includes( "location.hash" ), "the bare callback passes the # part on" );
		back = back.replace( "#", "?" );
	}
	assert.ok( back.startsWith( own + "/auth/callback?" ), "back to this server's callback: " + back );
	const page = await ( await fetch( back ) ).text();
	const m = /const msg=(\{.*?\}), origin=(".*?");/.exec( page );
	assert.ok( m, "the callback page carries a message for its opener" );
	return { page, msg:JSON.parse( m[1] ), origin:JSON.parse( m[2] ), ask:page.includes( 'id="ask"' ), back };
}
// a whole sign-in from the login form on `sock`
async function signIn( sock, id ) {
	const start = await sock.ask( { op:"providerStart", provider:id || "fake" } );
	assert.ok( start.ok, "sign-in started: " + start.message );
	const end = await popup( start.url );
	if( !end.msg.code ) return { start, end, reply:null };
	assert.equal( end.msg.state, start.state );
	return { start, end, reply:await sock.ask( { op:"providerFinish", code:end.msg.code } ) };
}

let failed = 0;
async function test( name, fn ) {
	try { await fn(); console.log( "ok   - " + name ); }
	catch( err ) { failed++; console.log( "FAIL - " + name + "\n       " + ( err && err.stack || err ).toString().split( "\n" ).join( "\n       " ) ); }
}

try {
	const page = await connectWhenUp( "login", own );
	let annName = null;

	await test( "only providers that are configured and switched on are offered", async ()=>{
		const r = await page.ask( { op:"providers" } );
		assert.deepEqual( r.list, [ { id:"closed", label:"Closed", icon:null }, { id:"fake", label:"Fake", icon:null }, { id:"open", label:"Open", icon:null } ] );
		const no = await page.ask( { op:"providerStart", provider:"off" } );
		assert.equal( no.ok, false );
	} );

	await test( "a first sign-in makes an account and signs the page in", async ()=>{
		const { start, end, reply } = await signIn( page );
		assert.ok( start.url.startsWith( fake + "/authorize?" ) );
		assert.equal( start.origin, own, "the page is told which origin will answer" );
		assert.equal( end.origin, own, "the answer is addressed to the page that asked" );
		assert.equal( end.ask, false, "the login server's own page is not asked to confirm" );
		assert.equal( reply.op, "provider" );
		assert.equal( reply.success, true );
		assert.equal( reply.name, "Ann Example" );
		annName = reply.name;
		const key = await page.next( ( m )=>m.op === "set" && m.value === "resume" );
		assert.ok( key.key, "a resume key follows, as after a password login" );
	} );

	await test( "logging out ends the automatic sign-in", async ()=>{
		const first = await connect( "login", own );
		await signIn( first );
		const key = ( await first.next( ( m )=>m.op === "set" && m.value === "resume" ) ).key;
		const again = await connect( "login", own );
		const back = await again.ask( { op:"resume", uid:key } );
		assert.equal( back.success, true, "the key signs a later page in" );
		const key2 = ( await again.next( ( m )=>m.op === "set" && m.value === "resume" ) ).key;
		again.send( { op:"logout" } );
		const after = await connect( "login", own );
		const gone = await after.ask( { op:"resume", uid:key2 } );
		assert.equal( gone.success, false, "after logout the key opens nothing" );
	} );

	await test( "the address that signed in comes back as a hint, and is passed to the provider when the page sends it", async ()=>{
		const s = await connect( "login", own );
		const { start, reply } = await signIn( s );
		assert.equal( reply.hint, "ann@example.test" );
		assert.equal( new URL( start.url ).searchParams.has( "login_hint" ), false, "nothing is hinted unless the page says so" );
		const hinted = await s.ask( { op:"providerStart", provider:"fake", hint:"ann@example.test" } );
		assert.equal( new URL( hinted.url ).searchParams.get( "login_hint" ), "ann@example.test" );
		const junk = await s.ask( { op:"providerStart", provider:"fake", hint:"not an address" } );
		assert.equal( new URL( junk.url ).searchParams.has( "login_hint" ), false );
	} );

	await test( "the same person signing in again gets the same account", async ()=>{
		const second = await connect( "login", own );
		const { reply } = await signIn( second );
		assert.equal( reply.success, true );
		assert.equal( reply.name, annName );
	} );

	await test( "a code only works once, and only for the socket that started the sign-in", async ()=>{
		const a = await connect( "login", own ), b = await connect( "login", own );
		const start = await a.ask( { op:"providerStart", provider:"fake" } );
		const end = await popup( start.url );
		const stolen = await b.ask( { op:"providerFinish", code:end.msg.code } );
		assert.equal( stolen.success, false, "another socket cannot redeem it" );
		const mine = await a.ask( { op:"providerFinish", code:end.msg.code } );
		assert.equal( mine.success, true );
		const again = await a.ask( { op:"providerFinish", code:end.msg.code } );
		assert.equal( again.success, false, "nor can it be used twice" );
		const replay = await ( await fetch( end.back ) ).text();
		assert.ok( replay.includes( "expired" ), "the callback address does nothing a second time" );
	} );

	await test( "an identity not meant for this sign-in or this application is refused", async ()=>{
		const s = await connect( "login", own );
		for( const flag of [ "badNonce", "badAudience" ] ) {
			provider[flag] = true;
			const start = await s.ask( { op:"providerStart", provider:"fake" } );
			const end = await popup( start.url );
			provider[flag] = false;
			assert.ok( end.msg.error && !end.msg.code, flag + " gives the page an error, not a code" );
		}
	} );

	await test( "a page this server does not know is named to the person before it gets anything", async ()=>{
		const s = await connect( "login", "https://elsewhere.example" );
		const start = await s.ask( { op:"providerStart", provider:"fake" } );
		const end = await popup( start.url );
		assert.equal( end.ask, true );
		assert.equal( end.origin, "https://elsewhere.example" );
		assert.ok( end.page.includes( "elsewhere.example" ) && end.page.includes( "ann@example.test" ) );
		const none = await connect( "login", null );
		const refused = await none.ask( { op:"providerStart", provider:"fake" } );
		assert.equal( refused.ok, false, "no page, no provider sign-in" );
	} );

	await test( "a provider set to create:false only opens accounts that already use it", async ()=>{
		provider.who = { sub:"3003", email:"new@example.test", email_verified:true, name:"New Person" };
		const s = await connect( "login", own );
		const { reply } = await signIn( s, "closed" );
		assert.equal( reply.success, false );
	} );

	// ---- an account with a password, and its profile page ----
	const bobPass = sack.SaltyRNG.id( "bob-password" );
	const bob = await connect( "login", own );
	let profile = null;
	const profileAsk = async ( m )=>{ const r = await profile.ask( m ); assert.equal( r.op, "result" ); return r; };
	const summary = ()=>{ profile.send( { op:"getProfile" } ); return profile.next( ( m )=>m.op === "profile" ); };
	// the page's side of adding a sign-in from the profile editor
	async function link( id ) {
		const start = await profileAsk( { op:"providerStart", provider:id || "fake" } );
		assert.ok( start.ok, start.error );
		const end = await popup( start.url );
		return profileAsk( { op:"providerFinish", code:end.msg.code } );
	}

	await test( "an email that already belongs to an account does not open it, or make a second one", async ()=>{
		const made = await bob.ask( { op:"create", account:"bob", user:"Bob", password:bobPass, email:sack.SaltyRNG.id( "bob@example.test" ) } );
		assert.equal( made.success, true );
		provider.who = { sub:"2002", email:"bob@example.test", email_verified:true, name:"Bob From Provider" };
		const s = await connect( "login", own );
		const { reply } = await signIn( s );
		assert.equal( reply.success, false );
		assert.match( reply.message, /already uses that email/ );
	} );

	await test( "the account's owner adds the sign-in from their profile, and it then opens that account", async ()=>{
		const info = await bob.ask( { op:"request", domain:"d3x0r.org", service:"login" } );
		assert.ok( info.ok, "bob reaches the login service's profile" );
		profile = await connect( "profile", own );
		profile.send( info.svc.key instanceof Array ? info.svc.key[0] : info.svc.key );
		const before = await profile.next( ( m )=>m.op === "profile" );
		assert.deepEqual( before.providers.map( ( p )=>[ p.id, p.linked ] ), [ [ "closed", false ], [ "fake", false ], [ "open", false ] ] );
		assert.equal( before.passwordless, false );

		const r = await link();
		assert.equal( r.ok, true, r.error );
		const after = await summary();
		assert.deepEqual( after.providers.find( ( p )=>p.id === "fake" ), { id:"fake", label:"Fake", icon:null, linked:true, as:"bob@example.test" } );

		const s = await connect( "login", own );
		const { reply } = await signIn( s );
		assert.equal( reply.success, true );
		assert.equal( reply.name, "Bob" );
	} );

	await test( "a sign-in that opens one account cannot be added to another", async ()=>{
		provider.who = { sub:"1001", email:"ann@example.test", email_verified:true, name:"Ann Example" };
		const r = await link();
		assert.equal( r.ok, false );
		assert.match( r.error, /another account/ );
	} );

	await test( "a login-form code cannot be spent as a profile link, and the other way round", async ()=>{
		provider.who = { sub:"4004", email:"x@example.test", email_verified:true, name:"X" };
		const start = await bob.ask( { op:"providerStart", provider:"fake" } );
		const end = await popup( start.url );
		const r = await profileAsk( { op:"providerFinish", code:end.msg.code } );
		assert.equal( r.ok, false );
	} );

	await test( "removing a sign-in closes that door again", async ()=>{
		const r = await profileAsk( { op:"unlinkProvider", provider:"fake" } );
		assert.equal( r.ok, true, r.error );
		assert.equal( ( await summary() ).providers.find( ( p )=>p.id === "fake" ).linked, false );
		provider.who = { sub:"2002", email:"bob@example.test", email_verified:true, name:"Bob From Provider" };
		const s = await connect( "login", own );
		const { reply } = await signIn( s );
		assert.equal( reply.success, false, "bob's email is still his; the provider no longer opens his account" );
	} );

	await test( "an account a provider made cannot lose its only sign-in until it has a password", async ()=>{
		provider.who = { sub:"1001", email:"ann@example.test", email_verified:true, name:"Ann Example" };
		const ann = await connect( "login", own );
		assert.equal( ( await signIn( ann ) ).reply.success, true );
		const info = await ann.ask( { op:"request", domain:"d3x0r.org", service:"login" } );
		profile = await connect( "profile", own );
		profile.send( info.svc.key instanceof Array ? info.svc.key[0] : info.svc.key );
		const p = await profile.next( ( m )=>m.op === "profile" );
		assert.equal( p.passwordless, true );
		assert.equal( ( await profileAsk( { op:"unlinkProvider", provider:"fake" } ) ).ok, false );
		const annPass = sack.SaltyRNG.id( "ann-password" );
		assert.equal( ( await profileAsk( { op:"setPassword", password:annPass } ) ).ok, true, "the first password needs no current one" );
		assert.equal( ( await summary() ).passwordless, false );
		assert.equal( ( await profileAsk( { op:"setPassword", password:"other", current:"wrong" } ) ).ok, false, "after that the current one is required" );
		assert.equal( ( await profileAsk( { op:"unlinkProvider", provider:"fake" } ) ).ok, true );
	} );

	await test( "a provider used without a secret signs the identity itself, and a forged one is refused", async ()=>{
		provider.who = { sub:"3003", email:"cy@example.test", email_verified:true, name:"Cy Example" };
		const s = await connect( "login", own );
		const { start, reply } = await signIn( s, "open" );
		assert.ok( start.url.includes( "response_type=id_token" ) );
		assert.equal( reply.success, true ); assert.equal( reply.name, "Cy Example" );
		provider.forged = true;
		const bad = await signIn( await connect( "login", own ), "open" );
		provider.forged = false;
		assert.equal( bad.reply, null );
		assert.ok( bad.end.msg.error, "a token signed by someone else opens nothing" );
	} );

	await test( "adding a sign-in that has an account of its own offers to merge that account in", async ()=>{
		// the profile open here is Ann's; Cy's account was made by the "open" provider above
		provider.who = { sub:"3003", email:"cy@example.test", email_verified:true, name:"Cy Example" };
		const r = await link( "open" );
		assert.equal( r.ok, false );
		assert.equal( r.merge, true, "it is offered, not done" );
		assert.equal( r.other, "Cy Example" );
		assert.equal( ( await summary() ).providers.find( ( p )=>p.id === "open" ).linked, false );
		const merged = await profileAsk( { op:"mergeAccount" } );
		assert.equal( merged.ok, true, merged.error );
		assert.equal( ( await profileAsk( { op:"mergeAccount" } ) ).ok, false, "the offer is spent" );
		assert.deepEqual( ( await summary() ).providers.find( ( p )=>p.id === "open" ), { id:"open", label:"Open", icon:null, linked:true, as:"cy@example.test" } );
		const s = await connect( "login", own );
		const { reply } = await signIn( s, "open" );
		assert.equal( reply.success, true );
		assert.equal( reply.name, annName, "Cy's sign-in now opens Ann's account" );
	} );

	await test( "an account a provider made keeps a second sign-in waiting until it takes a name of its own", async ()=>{
		// Dee signs in with one provider, Eve's account is what another provider made for the same person
		provider.who = { sub:"5005", email:"dee@example.test", email_verified:true, name:"Dee Example" };
		const dee = await connect( "login", own );
		assert.equal( ( await signIn( dee ) ).reply.name, "Dee Example" );
		provider.who = { sub:"6006", email:"eve@example.test", email_verified:true, name:"Eve Example" };
		assert.equal( ( await signIn( await connect( "login", own ), "open" ) ).reply.name, "Eve Example" );

		const info = await dee.ask( { op:"request", domain:"d3x0r.org", service:"login" } );
		profile = await connect( "profile", own );
		profile.send( info.svc.key instanceof Array ? info.svc.key[0] : info.svc.key );
		const p = await profile.next( ( m )=>m.op === "profile" );
		assert.equal( p.providerMade, true );
		assert.deepEqual( p.todo, [] );

		// proven, but not linked: it is left as a thing to do
		const r = await link( "open" );
		assert.equal( r.ok, false );
		assert.equal( r.needAccount, true );
		assert.equal( ( await profileAsk( { op:"mergeAccount" } ) ).ok, false, "nothing was offered to merge" );
		const waiting = await summary();
		assert.deepEqual( waiting.todo, [ { provider:"open", label:"Open", as:"eve@example.test" } ] );
		assert.equal( waiting.providers.find( ( x )=>x.id === "open" ).linked, false );
		assert.equal( ( await signIn( await connect( "login", own ), "open" ) ).reply.name, "Eve Example", "until then it opens what it always did" );

		// names that are taken are refused; then the account is made and both sign-ins open it
		assert.equal( ( await profileAsk( { op:"unify", account:"bob", name:"Dee" } ) ).ok, false );
		assert.equal( ( await profileAsk( { op:"unify", account:"dee", name:"Bob" } ) ).ok, false );
		const made = await profileAsk( { op:"unify", account:"dee", name:"Dee" } );
		assert.equal( made.ok, true, made.error );
		assert.deepEqual( made.linked, [ "Open" ] );
		const after = await summary();
		assert.equal( after.account, "dee" ); assert.equal( after.name, "Dee" );
		assert.equal( after.providerMade, false );
		assert.deepEqual( after.todo, [] );
		assert.deepEqual( after.linked.map( ( a )=>a.name ).sort(), [ "Dee Example", "Eve Example" ] );
		assert.deepEqual( after.providers.filter( ( x )=>x.linked ).map( ( x )=>[ x.id, x.as ] ), [ [ "fake", "dee@example.test" ], [ "open", "eve@example.test" ] ] );
		assert.equal( ( await signIn( await connect( "login", own ), "open" ) ).reply.name, "Dee" );
		provider.who = { sub:"5005", email:"dee@example.test", email_verified:true, name:"Dee Example" };
		assert.equal( ( await signIn( await connect( "login", own ) ) ).reply.name, "Dee" );
		assert.equal( ( await profileAsk( { op:"unify", account:"dee2", name:"Dee Two" } ) ).ok, false, "it has its name now" );

		// a named account links a new sign-in directly, as before
		provider.who = { sub:"7007", email:"dee-other@example.test", email_verified:true, name:"Dee Other" };
		assert.equal( ( await profileAsk( { op:"unlinkProvider", provider:"open" } ) ).ok, true );
		assert.equal( ( await link( "open" ) ).ok, true );
	} );

	await test( "the accounts and their sign-ins survive a look from a fresh password login", async ()=>{
		const s = await connect( "login", own );
		const r = await s.ask( { op:"login", account:"bob", password:bobPass } );
		assert.equal( r.success, true );
		assert.equal( r.name, "Bob" );
	} );
} catch( err ) {
	failed++;
	console.log( "FAIL - test run stopped:", err && err.stack || err, "\n---- server log tail ----\n" + serverLog.slice( -3000 ) );
}

clearTimeout( giveUp );
if( failed ) console.log( failed + " FAILED\n---- server log tail ----\n" + serverLog.slice( -4000 ) ); else console.log( "all passed" );
done( failed ? 1 : 0 );
