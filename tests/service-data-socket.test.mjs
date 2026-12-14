// What a service keeps against a user: through a running login server.
//
//   node --import sack.vfs/import tests/service-data-socket.test.mjs
//
// Starts the login server as a child process in a temporary folder under tests/, on a temporary sqlite
// file, pointed at itself (LOGIN_TOWERS) so it talks to no other login server.  Then plays
// a browser login and three services over the real sockets.

import {sack} from "sack.vfs"
import assert from "node:assert/strict"
import os from "node:os"
import path from "node:path"
import fs from "node:fs"
import {spawn} from "node:child_process"
import {fileURLToPath} from "node:url"

const JSOX = sack.JSOX;
const here = path.dirname( fileURLToPath( import.meta.url ) );
const port = 18600 + ( process.pid % 1000 );
// inside the package so the server still finds node_modules; removed again at the end
const work = fs.mkdtempSync( path.join( here, ".tmp-socket-test-" ) );
fs.mkdirSync( path.join( work, "fs" ) );
for( const f of [ "service.jsox", "service.badges.jsox" ] ) fs.copyFileSync( path.join( here, "..", f ), path.join( work, f ) );
fs.writeFileSync( path.join( work, "config.jsox" ), "{ allowGuestServices:false, profileOrigins:{ \"\":[ \"test.example\" ] }, publicUrls:[ \"https://login-a.test.example\", \"https://login-b.test.example\" ] }\n" );

const server = spawn( process.execPath
	, [ "--import", import.meta.resolve( "sack.vfs/import" ), path.join( here, "..", "server", "userDbServer.mjs" ) ]
	, { cwd:work, env:Object.assign( {}, process.env, { DSN:path.join( work, "test.db" ), PORT:String( port ), LOGIN_PORT:String( port )
		, LOGIN_TOWERS:JSON.stringify( [ "ws://localhost:" + port + "/" ] ) } ) } );
let serverLog = "";
server.stdout.on( "data", ( d )=>serverLog += d );
server.stderr.on( "data", ( d )=>serverLog += d );
server.on( "exit", ( code )=>{ if( !finishing ) { console.log( "FAIL - login server exited", code, "\n" + serverLog.slice( -3000 ) ); done( 1 ); } } );
let finishing = false;

const sockets = [];
function done( code ) {
	finishing = true;
	for( const s of sockets ) try { s.close( 1000, "done" ); } catch( err ) {}
	try { server.kill(); } catch( err ) {}
	setTimeout( ()=>{ try { fs.rmSync( work, { recursive:true, force:true } ); } catch( err ) {} process.exit( code ); }, 300 );
}
const giveUp = setTimeout( ()=>{ console.log( "FAIL - timed out\n---- server log tail ----\n" + serverLog.slice( -3000 ) ); fs.writeFileSync( path.join( here, ".last-server.log" ), serverLog ); done( 1 ); }, 45000 );

// a socket whose messages can be awaited by a test
function connect( protocol ) {
	return new Promise( ( res, rej )=>{
		const ws = sack.WebSocket.Client( "ws://localhost:" + port + "/", protocol, { perMessageDeflate:false } );
		const sock = { ws, got:[], waits:[]
			, send( m ) { ws.send( JSOX.stringify( m ) ); }
			, close( a, b ) { ws.close( a, b ); }
			// resolves with the first message (already received or yet to come) that `match` accepts
			, next( match ) {
				const i = sock.got.findIndex( match );
				if( i >= 0 ) return Promise.resolve( sock.got.splice( i, 1 )[0] );
				return new Promise( ( r )=>sock.waits.push( { match, r } ) );
			} };
		ws.onopen = ()=>{ sockets.push( sock ); res( sock ); };
		ws.onerror = ( e )=>rej( new Error( "connect failed" ) );
		ws.onmessage = ( text )=>{
			const msg = JSOX.parse( text );
			if( msg.op === "addMethod" ) return; // code for a real client; this test speaks the protocol itself
			const i = sock.waits.findIndex( ( w )=>w.match( msg ) );
			if( i >= 0 ) sock.waits.splice( i, 1 )[0].r( msg ); else sock.got.push( msg );
		};
	} );
}
async function connectWhenUp( protocol ) {
	for( let n = 0; n < 60; n++ ) {
		try { return await connect( protocol ); } catch( err ) { await new Promise( ( r )=>setTimeout( r, 250 ) ); }
	}
	throw new Error( "login server never came up" );
}

let n = 0;
const rid = ()=>"r" + ( ++n );
function service( sock, domain, name, profile, org ) {
	sock.send( { op:"register", sid:null, svc:{ org:org || "Test Org", domain, service:name, description:"test " + name
		, badges:{ play:{ name:"Play", description:"May play" } }, profile:profile || null } } );
	// answer every expect the way a real service does, and remember who was expected
	sock.expected = [];
	( async ()=>{ for(;;) {
		const msg = await sock.next( ( m )=>m.op === "expect" );
		sock.expected.push( msg );
		sock.send( { op:"expect", id:msg.id, key:[ "key-" + msg.UID ], addr:{ addr:[], port:1 } } );
	} } )();
}
async function ask( sock, msg ) {
	msg.id = rid();
	sock.send( msg );
	return sock.next( ( m )=>m.op === "data" && m.id === msg.id );
}
async function request( login, domain, name ) {
	const id = rid();
	login.send( { op:"request", id, domain, service:name } );
	return login.next( ( m )=>m.op === "request" && m.id === id );
}

let failed = 0;
async function test( name, fn ) {
	try { await fn(); console.log( "ok   -", name ); }
	catch( err ) { failed++; console.log( "FAIL -", name, "\n", err ); }
}

try {
	const promo = await connectWhenUp( "userDatabaseClient" );
	const trellis = await connect( "userDatabaseClient" );
	const stranger = await connect( "userDatabaseClient" );
	const unregistered = await connect( "userDatabaseClient" );
	service( promo, "test.example", "promo", [ { key:"first", label:"First name", type:"text" }
		, { key:"phone", label:"Mobile phone", type:"phone" }
		, { key:"tier", label:"Tier", type:"text", editable:false }
		, { key:"notes", label:"Staff notes", type:"text", hidden:true }
		, { key:"cards", label:"Casino cards", type:"list", item:[
			  { key:"property", label:"Casino", type:"choice", options:[ { value:"south-point", label:"South Point" }, { value:"rampart", label:"Rampart" } ] }
			, { key:"number", label:"Player number", type:"text" } ] } ] );
	service( trellis, "test.example", "trellis", [ { key:"vip", label:"VIP", type:"text", scope:"org" }
		, { key:"memo", label:"Memo", type:"text", scope:"service" } ] );
	const outsider = await connect( "userDatabaseClient" );
	service( outsider, "far.example", "elsewhere", null, "Other Org" );
	service( stranger, "other.example", "thing", [ { key:"nick", label:"Nickname", type:"text" } ] );

	const login = await connect( "login" );
	const createId = rid();
	login.send( { op:"create", id:createId, account:"pat-account", password:"hash-of-pass", user:"Pat Player", email:"hash-of-email" } );
	const created = await login.next( ( m )=>m.op === "create" && m.id === createId );
	assert.equal( created.success, true, "account created" );

	let UID = null;
	await test( "a user asking for the service is announced with a UID and their (empty) data", async ()=>{
		const reply = await request( login, "test.example", "promo" );
		assert.equal( reply.ok, true );
		const e = promo.expected[0];
		assert.ok( e && e.UID, "expect carried a UID" );
		assert.equal( e.rev, 0 );
		assert.deepEqual( e.data, {} );
		assert.equal( e.name, "Pat Player" );
		UID = e.UID;
	} );

	await test( "the service writes and reads its data for that user", async ()=>{
		const w = await ask( promo, { op:"setData", UID, set:{ first:"Pat", cards:[ { property:"south-point", number:"000123450" } ] } } );
		assert.equal( w.ok, true ); assert.equal( w.rev, 1 );
		const r = await ask( promo, { op:"getData", UID } );
		assert.equal( r.ok, true );
		assert.strictEqual( r.data.cards[0].number, "000123450" );
	} );

	await test( "another service of the same domain sees the same record and hears changes", async ()=>{
		assert.equal( ( await request( login, "test.example", "trellis" ) ).ok, true );
		const e = trellis.expected[0];
		assert.equal( e.UID, UID, "same UID within the domain" );
		assert.equal( e.data.first, "Pat", "expect carries the stored data" );
		const heard = trellis.next( ( m )=>m.op === "dataChanged" && m.UID === UID );
		const w = await ask( promo, { op:"setData", UID, set:{ phone:"+17025550100" } } );
		assert.equal( w.ok, true );
		const msg = await heard;
		assert.equal( msg.data.phone, "+17025550100" );
		assert.equal( msg.rev, w.rev );
	} );

	await test( "a service of another domain gets a different UID and cannot use this one", async ()=>{
		assert.equal( ( await request( login, "other.example", "thing" ) ).ok, true );
		const e = stranger.expected[0];
		assert.notEqual( e.UID, UID );
		const r = await ask( stranger, { op:"getData", UID } );
		assert.equal( r.ok, false ); assert.equal( "data" in r, false );
		const w = await ask( stranger, { op:"setData", UID, set:{ first:"Mallory" } } );
		assert.equal( w.ok, false );
		assert.equal( ( await ask( promo, { op:"getData", UID } ) ).data.first, "Pat" );
	} );

	await test( "a service keeps data of its own that the domain's other services do not see", async ()=>{
		assert.deepEqual( promo.expected[0].levels, { org:{ rev:0, data:{} }, service:{ rev:0, data:{} } }, "expect carries the other two levels" );
		const w = await ask( promo, { op:"setData", UID, scope:"service", set:{ seen:"12" } } );
		assert.equal( w.ok, true, w.error ); assert.equal( w.scope, "service" ); assert.equal( w.UID, UID, "still named by the UID the service knows" );
		assert.equal( ( await ask( promo, { op:"getData", UID, scope:"service" } ) ).data.seen, "12" );
		assert.deepEqual( ( await ask( trellis, { op:"getData", UID, scope:"service" } ) ).data, {}, "trellis has its own, empty" );
		assert.equal( "seen" in ( await ask( promo, { op:"getData", UID } ) ).data, false, "the domain's record is untouched" );
		assert.equal( ( await ask( promo, { op:"getData", UID, scope:"galaxy" } ) ).ok, false );
	} );

	await test( "data kept for the organization is shared across its domains, and with no other organization", async ()=>{
		const theirs = stranger.expected[0].UID; // same organization, another domain
		const heard = stranger.next( ( m )=>m.op === "dataChanged" && m.scope === "org" );
		const w = await ask( promo, { op:"setData", UID, scope:"org", set:{ member:"0077" } } );
		assert.equal( w.ok, true, w.error ); assert.equal( w.scope, "org" );
		const msg = await heard;
		assert.equal( msg.UID, theirs, "each domain is told by the UID it knows" );
		assert.equal( msg.data.member, "0077" );
		assert.equal( ( await ask( stranger, { op:"getData", UID:theirs, scope:"org" } ) ).data.member, "0077" );
		assert.equal( ( await ask( stranger, { op:"getData", UID, scope:"org" } ) ).ok, false, "but not by another domain's UID" );
		assert.equal( "member" in ( await ask( promo, { op:"getData", UID } ) ).data, false );
		assert.equal( ( await request( login, "far.example", "elsewhere" ) ).ok, true );
		const far = outsider.expected[0];
		assert.deepEqual( far.levels.org, { rev:0, data:{} }, "another organization starts empty" );
		assert.deepEqual( ( await ask( outsider, { op:"getData", UID:far.UID, scope:"org" } ) ).data, {} );
		assert.equal( ( await request( login, "test.example", "trellis" ) ).ok, true );
		assert.equal( trellis.expected[ trellis.expected.length - 1 ].levels.org.data.member, "0077", "a later expect carries it" );
	} );

	await test( "a socket that never registered a service is refused", async ()=>{
		const r = await ask( unregistered, { op:"getData", UID } );
		assert.equal( r.ok, false );
	} );

	// ---- the user editing those details through the profile socket ----
	let profile = null;
	async function profileAsk( msg ) {
		msg.id = rid();
		profile.send( msg );
		return profile.next( ( m )=>m.op === "result" && m.id === msg.id );
	}
	async function summary() {
		profile.send( { op:"getProfile" } );
		return profile.next( ( m )=>m.op === "profile" );
	}
	await test( "the profile page lists the site's fields and values, without hidden ones or other sites", async ()=>{
		await ask( promo, { op:"setData", UID, set:{ tier:"gold", notes:"prefers mornings" } } );
		const self = JSOX.parse( fs.readFileSync( path.join( work, "service.jsox" ), "utf8" ) );
		const info = await request( login, self.domain, self.service );
		assert.equal( info.ok, true, "the login server answers as its own service" );
		profile = await connect( "profile" );
		profile.ws.send( info.svc.key instanceof Array ? info.svc.key[0] : info.svc.key );
		const p = await profile.next( ( m )=>m.op === "profile" );
		assert.equal( p.name, "Pat Player" );
		assert.deepEqual( p.services.map( ( x )=>x.domain ), [ "test.example" ], "other.example is not shown to this page" );
		const site = p.services[0];
		assert.deepEqual( site.fields.map( ( f )=>f.key ), [ "first", "phone", "tier", "cards", "vip", "memo" ] );
		assert.equal( site.data.first, "Pat" );
		assert.equal( site.data.tier, "gold" );
		assert.equal( "notes" in site.data, false );
		assert.equal( JSOX.stringify( p ).includes( "prefers mornings" ), false );
	} );

	await test( "the user saves their details and the site's services hear it", async ()=>{
		const before = ( await summary() ).services[0];
		const heard = promo.next( ( m )=>m.op === "dataChanged" && m.UID === UID );
		const r = await profileAsk( { op:"setServiceData", domain:"test.example", rev:before.rev
			, set:{ first:" Patricia ", phone:"+1 (702) 555-0100", cards:[ { property:"rampart", number:"0042" }, { property:"", number:"" } ] } } );
		assert.equal( r.ok, true, r.error );
		const msg = await heard;
		assert.equal( msg.data.first, "Patricia", "trimmed" );
		assert.deepEqual( msg.data.cards, [ { property:"rampart", number:"0042" } ], "blank row dropped, leading zeros kept" );
		assert.equal( msg.data.tier, "gold", "what the user cannot edit is untouched" );
		assert.equal( msg.data.notes, "prefers mornings" );
		assert.equal( ( await summary() ).services[0].data.phone, "+1 (702) 555-0100" );
	} );

	await test( "the user cannot change read-only, hidden or undeclared fields, or another site's", async ()=>{
		for( const set of [ { tier:"platinum" }, { notes:"x" }, { admin:"yes" } ] )
			assert.equal( ( await profileAsk( { op:"setServiceData", domain:"test.example", set } ) ).ok, false, JSOX.stringify( set ) );
		assert.equal( ( await profileAsk( { op:"setServiceData", domain:"other.example", set:{ nick:"x" } } ) ).ok, false );
		assert.equal( ( await ask( promo, { op:"getData", UID } ) ).data.tier, "gold" );
	} );

	await test( "a field declared for the organization or for one service is saved at that level", async ()=>{
		const heard = stranger.next( ( m )=>m.op === "dataChanged" && m.scope === "org" );
		const r = await profileAsk( { op:"setServiceData", domain:"test.example", set:{ vip:"yes", memo:"left side", last:undefined, first:"Patricia" } } );
		assert.equal( r.ok, true, r.error );
		assert.equal( ( await heard ).data.vip, "yes", "the organization's other domain hears it" );
		assert.equal( ( await ask( trellis, { op:"getData", UID, scope:"service" } ) ).data.memo, "left side", "kept for the service that declared it" );
		assert.equal( "memo" in ( await ask( promo, { op:"getData", UID, scope:"service" } ) ).data, false );
		const plain = ( await ask( promo, { op:"getData", UID } ) ).data;
		assert.equal( "vip" in plain || "memo" in plain, false, "neither went into the domain's record" );
		assert.equal( ( await ask( promo, { op:"getData", UID, scope:"org" } ) ).data.member, "0077", "what the service kept there is still there" );
		const site = ( await summary() ).services[0];
		assert.equal( site.data.vip, "yes" ); assert.equal( site.data.memo, "left side" );
	} );

	await test( "bad values and a stale copy are refused", async ()=>{
		assert.equal( ( await profileAsk( { op:"setServiceData", domain:"test.example", set:{ phone:"call me" } } ) ).ok, false );
		assert.equal( ( await profileAsk( { op:"setServiceData", domain:"test.example", set:{ cards:[ { property:"nowhere", number:"1" } ] } } ) ).ok, false );
		const stale = await profileAsk( { op:"setServiceData", domain:"test.example", rev:0, set:{ first:"Old" } } );
		assert.equal( stale.ok, false ); assert.equal( stale.conflict, true );
	} );

	// the same through the package a real service uses, running the code the server ships
	await test( "UserDbRemote.getData / setData and the dataChanged event work for a real service", async ()=>{
		const cfg = path.join( work, "svc" ) + path.sep;
		fs.mkdirSync( cfg );
		fs.writeFileSync( cfg + "service.jsox", '{ org:"Test Org", domain:"test.example", service:"remote-svc", description:"through the package" }' );
		fs.writeFileSync( cfg + "service.badges.jsox", '{ play:{ name:"Play", description:"May play" } }' );
		process.env.LOGIN_TOWERS = JSON.stringify( [ "ws://localhost:" + port + "/" ] );
		const { UserDbRemote } = await import( "@d3x0r/user-database-remote" );
		let expected = null, changed = null;
		UserDbRemote.on( "expect", ( msg )=>{ expected = msg; return "remote-key"; } );
		UserDbRemote.on( "dataChanged", ( msg )=>{ changed = msg; } );
		const remote = await UserDbRemote.open( { port:1, configPath:cfg } );
		sockets.push( remote );
		await new Promise( ( r )=>setTimeout( r, 1000 ) ); // let it take its methods and register
		assert.equal( ( await request( login, "test.example", "remote-svc" ) ).ok, true );
		// registered now: it was told where browsers reach the login server, and knows which one it dialled
		assert.deepEqual( UserDbRemote.publicUrls, [ "https://login-a.test.example", "https://login-b.test.example" ] );
		assert.deepEqual( UserDbRemote.loginUrls, UserDbRemote.publicUrls );
		assert.equal( UserDbRemote.tower, "ws://localhost:" + port + "/" );
		assert.equal( expected && expected.UID, UID );
		const r = await UserDbRemote.getData( UID );
		assert.equal( r.ok, true ); assert.equal( r.data.first, "Patricia" );
		const w = await UserDbRemote.setData( UID, { last:"Player" } ); // plain values mean `set`
		assert.equal( w.ok, true ); assert.equal( w.data.last, "Player" );
		const stale = await UserDbRemote.setData( UID, { set:{ last:"X" }, rev:r.rev } );
		assert.equal( stale.conflict, true );
		await ask( promo, { op:"setData", UID, unset:[ "phone" ] } );
		await new Promise( ( r )=>setTimeout( r, 300 ) );
		assert.ok( changed && changed.UID === UID && !( "phone" in changed.data ), "heard the other service's change" );
	} );

	await test( "merging a second account brings in what services kept for it, under ids the services can follow", async ()=>{
		// a second account, which used promo (as the first did) and a site the first never has
		const solo = await connect( "userDatabaseClient" );
		service( solo, "solo.example", "solo", null, "Solo Org" );
		await new Promise( ( r )=>setTimeout( r, 300 ) );
		const second = await connect( "login" );
		const id2 = rid();
		second.send( { op:"create", id:id2, account:"sam-account", password:"hash-of-sam", user:"Sam Second", email:"hash-of-sam-email" } );
		assert.equal( ( await second.next( ( m )=>m.op === "create" && m.id === id2 ) ).success, true );
		const seen = promo.expected.length;
		assert.equal( ( await request( second, "test.example", "promo" ) ).ok, true );
		const UID2 = promo.expected[seen].UID;
		assert.notEqual( UID2, UID );
		await ask( promo, { op:"setData", UID:UID2, set:{ first:"Samuel", nick:"Sam" } } );
		assert.equal( ( await request( second, "solo.example", "solo" ) ).ok, true );
		const soloUID = solo.expected[0].UID;
		await ask( solo, { op:"setData", UID:soloUID, set:{ seat:"12" } } );

		// the first account shows it holds the second, and merges it in
		assert.equal( ( await profileAsk( { op:"mergeStart", account:"sam-account", password:"wrong" } ) ).ok, false );
		assert.equal( ( await profileAsk( { op:"mergeAccount" } ) ).ok, false, "nothing is merged without proof" );
		const offered = await profileAsk( { op:"mergeStart", account:"sam-account", password:"hash-of-sam" } );
		assert.equal( offered.ok, true, offered.error );
		assert.equal( offered.other, "Sam Second" );
		// both accounts wore a sash for promo; the one account now holds both, and is asked which to wear
		const picks = [];
		const answer = ( sock )=>sock.next( ( m )=>m.op === "pickSash" ).then( ( m )=>{
			picks.push( m.choices );
			sock.send( { op:"pickSash", ok:true, sash:m.choices[m.choices.length - 1].name } );
			answer( sock );
		} );
		answer( login );
		const heard = promo.next( ( m )=>m.op === "userMerged" );
		const merged = await profileAsk( { op:"mergeAccount" } );
		assert.equal( merged.ok, true, merged.error );
		const note = await heard;
		assert.equal( note.from, UID2, "the site's services are told which id became which" );
		assert.equal( note.to, UID );

		// both ids reach one record; what the surviving account already had wins
		const a = await ask( promo, { op:"getData", UID } ), b = await ask( promo, { op:"getData", UID:UID2 } );
		assert.equal( a.data.first, "Patricia" );
		assert.equal( a.data.nick, "Sam" );
		assert.deepEqual( b.data, a.data );
		assert.equal( b.UID, UID2, "the answer names the user the way the service asked" );

		// a site only the merged account used keeps the id it knew
		const before = solo.expected.length;
		assert.equal( ( await request( login, "solo.example", "solo" ) ).ok, true );
		assert.equal( solo.expected[before].UID, soloUID );
		assert.equal( solo.expected[before].data.seat, "12" );
		assert.equal( "was" in solo.expected[before], false );

		// later arrivals name the old id, for a service that was not connected when it happened
		const at = promo.expected.length;
		assert.equal( ( await request( login, "test.example", "promo" ) ).ok, true );
		assert.equal( promo.expected[at].UID, UID );
		assert.deepEqual( promo.expected[at].was, [ UID2 ] );
		assert.ok( picks.length >= 1 && picks[0].length === 2, "asked which of the two promo sashes to wear: " + JSON.stringify( picks ) );

		// the merged account's name and password now open the surviving account
		const again = await connect( "login" );
		const lid = rid();
		again.send( { op:"login", id:lid, account:"sam-account", password:"hash-of-sam" } );
		assert.equal( ( await again.next( ( m )=>m.op === "login" && m.id === lid ) ).success, true );
		const at2 = promo.expected.length;
		assert.equal( ( await request( again, "test.example", "promo" ) ).ok, true );
		assert.equal( promo.expected[at2].UID, UID );
		assert.equal( promo.expected[at2].name, "Pat Player" );
		assert.equal( ( await profileAsk( { op:"mergeStart", account:"sam-account", password:"hash-of-sam" } ) ).ok, false, "it cannot be merged again" );
	} );
} catch( err ) {
	failed++;
	console.log( "FAIL - setup\n", err, "\n---- server log tail ----\n" + serverLog.slice( -3000 ) );
}

clearTimeout( giveUp );
console.log( failed ? ( failed + " FAILED" ) : "all passed" );
done( failed ? 1 : 0 );
