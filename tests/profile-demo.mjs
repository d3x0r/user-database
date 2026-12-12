// A throwaway login server to look at the profile editor with.
//
//   node --import sack.vfs/import tests/profile-demo.mjs [port]
//
// Starts the login server in a temporary folder under tests/ on a temporary sqlite file,
// pointed at itself, registers a pretend site ("demo.example", service "promo") that
// declares some fields, creates the account  demo / demo  and lets it into that site.
// Open the printed address and sign in.  Ctrl-C stops it and removes the folder.

import {sack} from "sack.vfs"
import {SaltyRNG} from "@d3x0r/srg2"
import path from "node:path"
import fs from "node:fs"
import http from "node:http"
import {spawn} from "node:child_process"
import {fileURLToPath} from "node:url"

const JSOX = sack.JSOX;
const here = path.dirname( fileURLToPath( import.meta.url ) );
const port = Number( process.argv[2] ) || 18599;
const work = fs.mkdtempSync( path.join( here, ".tmp-profile-demo-" ) );
fs.mkdirSync( path.join( work, "fs" ) );
for( const f of [ "service.jsox", "service.badges.jsox" ] ) fs.copyFileSync( path.join( here, "..", f ), path.join( work, f ) );
// a pretend sign-in provider on the next port, so the "Sign in with ..." buttons can be tried
const fake = "http://localhost:" + ( port + 1 );
const codes = new Map();
const b64 = ( o )=>Buffer.from( JSON.stringify( o ) ).toString( "base64url" );
http.createServer( ( req, res )=>{
	const url = new URL( req.url, fake );
	if( url.pathname === "/authorize" ) {
		const link = ( who )=>{
			const code = "c" + Math.random().toString( 36 ).slice( 2 );
			codes.set( code, { nonce:url.searchParams.get( "nonce" ), aud:url.searchParams.get( "client_id" ), who } );
			const back = new URL( url.searchParams.get( "redirect_uri" ) );
			back.searchParams.set( "code", code );
			back.searchParams.set( "state", url.searchParams.get( "state" ) );
			return '<p><a href="' + back.href + '">Continue as ' + who.name + '</a></p>';
		};
		res.writeHead( 200, { "Content-Type":"text/html" } );
		return res.end( '<body style="font-family:sans-serif;padding:2em"><h3>Pretend provider</h3>'
			+ link( { sub:"p1", name:"Pat Provider", email:"pat@demo.example", email_verified:true } )
			+ link( { sub:"p2", name:"Sam Provider", email:"sam@demo.example", email_verified:true } ) + '</body>' );
	}
	if( url.pathname === "/token" ) {
		let body = "";
		req.on( "data", ( d )=>body += d );
		req.on( "end", ()=>{
			const c = codes.get( new URLSearchParams( body ).get( "code" ) );
			res.writeHead( c ? 200 : 400, { "Content-Type":"application/json" } );
			res.end( c ? JSON.stringify( { access_token:"x", id_token:b64( {} ) + "." + b64( Object.assign(
				{ iss:fake, aud:c.aud, nonce:c.nonce, exp:Math.floor( Date.now() / 1000 ) + 300 }, c.who ) ) + ".x" } ) : "{}" );
		} );
		return;
	}
	res.writeHead( 404 ); res.end();
} ).listen( port + 1 );
fs.writeFileSync( path.join( work, "config.jsox" ), JSOX.stringify( { allowGuestServices:false, providers:{
	demo:{ label:"Demo Provider", clientId:"demo", clientSecret:"demo", authorize:fake + "/authorize", token:fake + "/token", issuer:fake } } } ) + "\n" );

const server = spawn( process.execPath
	, [ "--import", import.meta.resolve( "sack.vfs/import" ), path.join( here, "..", "server", "userDbServer.mjs" ) ]
	, { cwd:work, stdio:[ "ignore", "ignore", "inherit" ]
	  , env:Object.assign( {}, process.env, { DSN:path.join( work, "demo.db" ), PORT:String( port ), LOGIN_PORT:String( port )
		, LOGIN_TOWERS:JSON.stringify( [ "ws://localhost:" + port + "/" ] ) } ) } );

function stop() {
	try { server.kill(); } catch( err ) {}
	setTimeout( ()=>{ try { fs.rmSync( work, { recursive:true, force:true } ); } catch( err ) {} process.exit( 0 ); }, 300 );
}
process.on( "SIGINT", stop );
process.on( "SIGTERM", stop );
server.on( "exit", ( code )=>{ console.log( "login server exited", code ); stop(); } );

function connect( protocol ) {
	return new Promise( ( res, rej )=>{
		const ws = sack.WebSocket.Client( "ws://localhost:" + port + "/", protocol, { perMessageDeflate:false } );
		const sock = { ws, waits:[], got:[]
			, send( m ) { ws.send( JSOX.stringify( m ) ); }
			, next( match ) {
				const i = sock.got.findIndex( match );
				if( i >= 0 ) return Promise.resolve( sock.got.splice( i, 1 )[0] );
				return new Promise( ( r )=>sock.waits.push( { match, r } ) );
			} };
		ws.onopen = ()=>res( sock );
		ws.onerror = ()=>rej( new Error( "connect failed" ) );
		ws.onmessage = ( text )=>{
			const msg = JSOX.parse( text );
			if( msg.op === "addMethod" ) return;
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

// the pretend site
const promo = await connectWhenUp( "userDatabaseClient" );
promo.send( { op:"register", sid:null, svc:{ org:"Demo Org", domain:"demo.example", service:"promo", description:"Pretend promotion site"
	, badges:{ play:{ name:"Play", description:"May play" } }
	, profile:[ { key:"first", label:"First name", type:"text" }
	          , { key:"last", label:"Last name", type:"text" }
	          , { key:"phone", label:"Mobile phone", type:"phone", hint:"Used to send you a code." }
	          , { key:"email", label:"Email", type:"email" }
	          , { key:"tier", label:"Status", type:"text", editable:false }
	          , { key:"cards", label:"Casino card", type:"list", max:10, item:[
	                { key:"property", label:"Casino", type:"choice", options:[ { value:"south-point", label:"South Point" }, { value:"rampart", label:"Rampart" } ] }
	              , { key:"number", label:"Player number", type:"text", max:20 } ] } ] } } );
( async ()=>{ for(;;) {
	const msg = await promo.next( ( m )=>m.op === "expect" );
	promo.send( { op:"expect", id:msg.id, key:[ "demo-key" ], addr:{ addr:[], port:1 } } );
	if( !msg.rev ) promo.send( { op:"setData", id:"seed", UID:msg.UID, set:{ tier:"Gold", cards:[ { property:"south-point", number:"000123450" } ] } } );
} } )();
promo.next( ( m )=>m.op === "dataChanged" ).then( function again( msg ) {
	console.log( "the site was told of a change:", JSOX.stringify( msg.data ) );
	promo.next( ( m )=>m.op === "dataChanged" ).then( again );
} );

// the account, let into the site once so it has that site's sash
const login = await connect( "login" );
login.send( { op:"create", id:"c", account:"demo", password:SaltyRNG.id( "demo" ), user:"Demo Player", email:SaltyRNG.id( "demo@example.com" ) } );
await login.next( ( m )=>m.op === "create" );
login.send( { op:"request", id:"r", domain:"demo.example", service:"promo" } );
await login.next( ( m )=>m.op === "request" );

console.log( "\nProfile editor:  http://localhost:" + port + "/profile/\nSign in as  demo  with password  demo.  Ctrl-C to stop.\n" );
