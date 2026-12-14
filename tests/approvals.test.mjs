// Letting new domains, services and instances in: through a running login server with
// requireApproval switched on.
//
//   node --import sack.vfs/import tests/approvals.test.mjs
//
// Starts the login server as a child process in a temporary folder under tests/, on a temporary
// sqlite file, pointed at itself.  Then plays two users, their profile pages, and services.

import {sack} from "sack.vfs"
import assert from "node:assert/strict"
import os from "node:os"
import path from "node:path"
import fs from "node:fs"
import {spawn} from "node:child_process"
import {fileURLToPath} from "node:url"

const JSOX = sack.JSOX;
const here = path.dirname( fileURLToPath( import.meta.url ) );
const port = 19700 + ( process.pid % 1000 );
// inside the package so the server still finds node_modules; removed again at the end
const work = fs.mkdtempSync( path.join( here, ".tmp-approval-test-" ) );
fs.mkdirSync( path.join( work, "fs" ) );
for( const f of [ "service.jsox", "service.badges.jsox" ] ) fs.copyFileSync( path.join( here, "..", f ), path.join( work, f ) );
fs.writeFileSync( path.join( work, "config.jsox" ), "{ allowGuestServices:false, requireApproval:true }\n" );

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
function service( sock, org, domain, name, sid, badges ) {
	sock.send( { op:"register", sid:sid || null, svc:{ org, domain, service:name, description:"test " + name
		, badges:badges || { play:{ name:"Play", description:"May play" } }, profile:null } } );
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


// a user: an account, signed in on a login socket
async function person( account, name ) {
	const login = await connect( "login" );
	const id = rid();
	login.send( { op:"create", id, account, password:"hash-of-pass", user:name, email:"hash-of-" + account } );
	assert.equal( ( await login.next( ( m )=>m.op === "create" && m.id === id ) ).success, true, "account " + account + " created" );
	return login;
}
// that user's profile page
async function page( login ) {
	const self = JSOX.parse( fs.readFileSync( path.join( work, "service.jsox" ), "utf8" ) );
	const info = await request( login, self.domain, self.service );
	assert.equal( info.ok, true, "the login server answers as its own service" );
	const sock = await connect( "profile" );
	sock.ws.send( info.svc.key instanceof Array ? info.svc.key[0] : info.svc.key );
	sock.first = await sock.next( ( m )=>m.op === "profile" );
	sock.ask = async ( msg )=>{ msg.id = rid(); sock.send( msg ); return sock.next( ( m )=>m.op === "result" && m.id === msg.id ); };
	sock.summary = ()=>{ sock.send( { op:"getProfile" } ); return sock.next( ( m )=>m.op === "profile" ); };
	return sock;
}
const quietly = ( ms )=>new Promise( ( r )=>setTimeout( r, ms || 500 ) );
const tagsOf = ( summary, sash )=>( summary.sashes.find( ( x )=>x.name === sash ) || { badges:[] } ).badges.map( ( b )=>b.tag || b );

try {
	const alpha = await connectWhenUp( "userDatabaseClient" );
	const owner = await person( "owner-account", "Olive Owner" );
	const other = await person( "other-account", "Otto Other" );
	// the first user to ask for the login server's own service owns it
	const ownerPage = await page( owner );
	const otherPage = await page( other );

	await test( "anyone may start a new organization, and owns what they started", async ()=>{
		service( alpha, "Org One", "a.example", "alpha" );
		assert.equal( ( await request( owner, "a.example", "alpha" ) ).ok, true );
		const tags = tagsOf( await ownerPage.summary(), "Master:alpha@a.example" );
		for( const tag of [ "play", "grant-instance", "grant-service:a.example", "grant-domain:Org One" ] )
			assert.ok( tags.includes( tag ), "the owner's master sash carries " + tag + ": " + tags );
	} );

	let betaRequest = null;
	const beta = await connect( "userDatabaseClient" );
	await test( "a new service in that domain waits, and only those who may grant it are asked", async ()=>{
		service( beta, "Org One", "a.example", "beta" );
		const asked = ownerPage.next( ( m )=>m.op === "approval" );
		const r = await request( other, "a.example", "beta" );
		assert.equal( r.ok, false, "asking for it does not create it" );
		assert.equal( r.approval, true, "and says it is waiting for approval" );
		betaRequest = ( await asked ).request;
		assert.equal( betaRequest.kind, "service" );
		assert.equal( betaRequest.domain, "a.example" ); assert.equal( betaRequest.service, "beta" ); assert.equal( betaRequest.org, "Org One" );
		await quietly();
		assert.equal( otherPage.got.some( ( m )=>m.op === "approval" ), false, "the other user is not asked" );
		assert.deepEqual( ( await otherPage.summary() ).approvals, [] );
		assert.deepEqual( ( await ownerPage.summary() ).approvals.map( ( a )=>a.id ), [ betaRequest.id ] );
		const no = await otherPage.ask( { op:"approve", request:betaRequest.id } );
		assert.equal( no.ok, false, "and cannot approve it by knowing its id" );
	} );

	await test( "approving it creates the service for the approver, and users can then reach it", async ()=>{
		const r = await ownerPage.ask( { op:"approve", request:betaRequest.id } );
		assert.equal( r.ok, true, r.error ); assert.equal( r.outcome, "approved" );
		const done = await ownerPage.next( ( m )=>m.op === "approvalDone" && m.id === betaRequest.id );
		assert.equal( done.outcome, "approved" ); assert.equal( done.by, "Olive Owner" );
		assert.ok( tagsOf( await ownerPage.summary(), "Master:beta@a.example" ).includes( "grant-instance" ), "the approver owns the new service" );
		assert.equal( ( await request( other, "a.example", "beta" ) ).ok, true );
		assert.equal( ( await ownerPage.ask( { op:"approve", request:betaRequest.id } ) ).ok, false, "a settled request cannot be settled again" );
	} );

	const gamma = await connect( "userDatabaseClient" );
	await test( "a new domain in the organization waits too; refusing it stops it being raised again", async ()=>{
		service( gamma, "Org One", "b.example", "gamma" );
		const asked = ownerPage.next( ( m )=>m.op === "approval" );
		assert.equal( ( await request( other, "b.example", "gamma" ) ).ok, false );
		const req = ( await asked ).request;
		assert.equal( req.kind, "domain" ); assert.equal( req.domain, "b.example" );
		const r = await ownerPage.ask( { op:"deny", request:req.id } );
		assert.equal( r.ok, true, r.error ); assert.equal( r.outcome, "refused" );
		assert.equal( ( await request( other, "b.example", "gamma" ) ).ok, false, "still not there" );
		await quietly();
		assert.deepEqual( ( await ownerPage.summary() ).approvals, [], "and nobody is asked a second time" );
	} );

	await test( "a service cannot declare a grant badge for itself", async ()=>{
		const delta = await connect( "userDatabaseClient" );
		service( delta, "Org Two", "c.example", "delta", null, { play:{ name:"Play" }, "grant-domain:Org One":{ name:"Sneaky" }, "grant-instance":{ name:"Mine" } } );
		await quietly( 300 ); // let the registration land before a user asks for it
		assert.equal( ( await request( other, "c.example", "delta" ) ).ok, true, "a new organization needs nobody" );
		const tags = tagsOf( await otherPage.summary(), "Master:delta@c.example" );
		assert.equal( tags.includes( "grant-domain:Org One" ), false, "not the other organization's: " + tags );
		assert.ok( tags.includes( "grant-domain:Org Two" ) && tags.includes( "grant-instance" ), "its own, made by the login server: " + tags );
		// and holding Org Two's does nothing in Org One
		const epsilon = await connect( "userDatabaseClient" );
		service( epsilon, "Org One", "a.example", "epsilon" );
		const asked = ownerPage.next( ( m )=>m.op === "approval" && m.request.service === "epsilon" );
		assert.equal( ( await request( other, "a.example", "epsilon" ) ).ok, false );
		await asked;
	} );

	let sid = null;
	await test( "a new instance of a service waits; someone handed the badge can let it in, and the others asked hear", async ()=>{
		const made = await ownerPage.ask( { op:"createSash", domain:"a.example", service:"alpha", name:"ops", badges:[ "grant-instance" ] } );
		assert.equal( made.ok, true, made.error );
		const given = await ownerPage.ask( { op:"grantSash", domain:"a.example", service:"alpha", sash:"ops", account:"other-account" } );
		assert.equal( given.ok, true, given.error );
		const second = await connect( "userDatabaseClient" );
		const askedOwner = ownerPage.next( ( m )=>m.op === "approval" && m.request.kind === "instance" );
		const askedOther = otherPage.next( ( m )=>m.op === "approval" && m.request.kind === "instance" );
		service( second, "Org One", "a.example", "alpha" );
		const req = ( await askedOwner ).request;
		assert.equal( ( await askedOther ).request.id, req.id, "both are asked about the same request" );
		assert.equal( req.service, "alpha" );
		await quietly();
		assert.equal( second.got.some( ( m )=>m.op === "register" ), false, "it is not registered while it waits" );
		const r = await otherPage.ask( { op:"approve", request:req.id } );
		assert.equal( r.ok, true, r.error );
		const heard = await ownerPage.next( ( m )=>m.op === "approvalDone" && m.id === req.id );
		assert.equal( heard.outcome, "approved" ); assert.equal( heard.by, "Otto Other" );
		const reg = await second.next( ( m )=>m.op === "register" );
		assert.equal( reg.ok, true ); assert.ok( reg.sid );
		assert.equal( "publicUrls" in reg, false, "no public address is configured, so none is told" );
		sid = reg.sid;
		second.close( 1000, "restart" );
		await quietly();
	} );

	await test( "an instance coming back with the id it was given needs nobody", async ()=>{
		const back = await connect( "userDatabaseClient" );
		service( back, "Org One", "a.example", "alpha", sid );
		const reg = await back.next( ( m )=>m.op === "register" );
		assert.equal( reg.ok, true );
		assert.equal( ( await ownerPage.summary() ).approvals.some( ( a )=>a.kind === "instance" ), false );
	} );

	await test( "a waiting instance that goes away takes its request with it", async ()=>{
		const flaky = await connect( "userDatabaseClient" );
		const asked = ownerPage.next( ( m )=>m.op === "approval" && m.request.kind === "instance" );
		service( flaky, "Org One", "a.example", "beta" );
		const req = ( await asked ).request;
		flaky.close( 1000, "gone" );
		const done = await ownerPage.next( ( m )=>m.op === "approvalDone" && m.id === req.id );
		assert.equal( done.outcome, "cancelled" );
		assert.equal( ( await ownerPage.ask( { op:"approve", request:req.id } ) ).ok, false );
	} );

	await test( "a grant badge can only be handed out by someone who holds it", async ()=>{
		// Otto owns delta (Org Two); its master sash has no badge of Org One to give, and asking by name is refused
		const r = await otherPage.ask( { op:"createSash", domain:"c.example", service:"delta", name:"reach", badges:[ "grant-domain:Org One" ] } );
		assert.equal( r.ok, false );
	} );
} catch( err ) {
	failed++;
	console.log( "FAIL - setup\n", err, "\n---- server log tail ----\n" + serverLog.slice( -3000 ) );
}

clearTimeout( giveUp );
console.log( failed ? ( failed + " FAILED" ) : "all passed" );
done( failed ? 1 : 0 );
