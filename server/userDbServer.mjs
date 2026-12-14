
//console.log( "meta?", import.meta );
const debug_ = false;
const debug_messages_ = false;
const _debug_email = false;
const enable_device_tracking = false;
const track_unique_identifiers = false;
const enable_reconnect = true;

import DNS from 'dns';
import {debug} from "./debug.mjs"

const colons = import.meta.url.split(':');
const where = colons.length===2?colons[1].slice(1):(colons[1].slice( 3) + ":" + colons[2]);
const nearIdx = where.lastIndexOf( "/" );
const nearPath = where.substr(0, nearIdx );
//console.log( "environment:", process.env );

import path from "path";
import {sack} from "sack.vfs"
const disk = sack.Volume();
import {ObjectStorage} from "sack.vfs/object-storage"
import {getRequestHandler} from "sack.vfs/apps/http-ws";
import {Protocol} from "sack.vfs/protocol";
const  { OAuth2Client} = (await import( "google-auth-library" ).catch( ()=>({ OAuth2Client: null })) );
import {checkEmail} from "./emailValidator.mjs"
const client = OAuth2Client?new OAuth2Client():null;

import {enableLogin} from "@d3x0r/user-database-remote/enableLogin.mjs";


import {config,registerReply,publicAddress} from "./config.mjs";

import {handleRequest as socketHandleRequest} from "@d3x0r/socket-service";
const withLoader = true;//process.env.SELF_LOADED;
const resourcePath = [process.env.RESOURCE_PATH, (nearPath + "/../ui")];
const npmPath = [process.env.NPM_PATH, (nearPath+"/..")];

sack.system.programName = "@d3x0r/Login Services";
sack.system.enableExitSignal( ()=>{
	process.exit(1);
} );

// make sure we load the import script

const JSOX = sack.JSOX;
import {UserDb,User,Device,UniqueIdentifier,go,l as db,settle} from "./userDb.mjs"
import {sameService, domainName} from "./db/Service.mjs"
import {sameSash} from "./db/Sash.mjs"
import {ServiceData, serviceGetData, serviceSetData, mergeFields, splitPatch, userView, userPatch, domainVisible, originHost} from "./db/ServiceData.mjs"
import {Providers, callbackPage, relayPage, GOOGLE_CLIENT_ID} from "./providers.mjs"
import {mayGrant, grantTag, isGrantTag, requestApproval, pendingFor, decide, watch, cancelFor, isAdmitted, isWaiting, addressOf} from "./approvals.mjs"
const providers = new Providers( config );
console.log( "sign-in providers offered:", providers.list().map( ( p )=>p.id ).join( ", " ) || "none" );

// is this registration the login server's own service (service.jsox beside it)
let ownService;
function isOwnService( svc ) {
	if( ownService === undefined ) {
		try { ownService = JSOX.parse( sack.Volume.readAsString( "service.jsox" ) ); } catch( err ) { ownService = null; }
	}
	return !!ownService && !!svc && svc.domain === ownService.domain && svc.service === ownService.service;
}

// the name of the organization a service belongs to
function orgName( service ) {
	const org = service && service.domain && service.domain.org;
	return ( org && org.name ) || null;
}

const storageDb = sack.DB( process.env.DSN || config.dsn || "maria-udb");

const storage = new ObjectStorage( storageDb );//( "fs/data.os" );
UserDb.hook( storage );

const clientConfig = {
	google: !!client
};

const methods = disk.read( nearPath+"/userDbMethods.js" ).toString();
const methodMsg = JSON.stringify( {op:"addMethod", code:methods, config:clientConfig} );

const serviceMethods = disk.read( nearPath+"/serviceDbMethods.js" ).toString();
const serviceMethodMsg = JSON.stringify( {op:"addMethod", code:serviceMethods} );

const serviceLoginScript = disk.read( nearPath+"/serviceLogin.mjs" ).toString();

import {UserDbRemote} from "./serviceLogin.mjs";

debug( "getting request handler?", process.env.RESOURCE_PATH || (nearPath + "/../ui")  );
export const loginRequest = getRequestHandler(	{ 
		resourcePath,
		npmPath
		} );
 
//import {UserDbServer} from "./userDbLoginService.mjs";
//const methodMsg = JSON.stringify( {op:"addMethod", code:methods} );



const l = {
	newClients : [],
	services : new Map(),
	states : [],
	expect : new Map(),
	nameIndexDelete( name ) { try { db.name && db.name.delete && db.name.delete( name ); } catch( err ) { console.log( "name index delete failed:", err ); } },
	emailIndexDelete( email ) { try { db.email && db.email.delete && db.email.delete( email ); } catch( err ) { console.log( "email index delete failed:", err ); } },
}


const resourcePerms22 = [
	{  file:"ui/admin/adminForm.html",  perm:"edit",   fallback:"ui/admin/noPerm.html" }
	,{ file:"ui/admin/adminForm.js",    perm:"edit",   fallback:null  }
]

const resourcePerms = {
	"ui": {
		admin: {
			"adminForm.html": { perm:"edit",   fallback:"ui/admin/noPerm.html" },
			"adminForm.js": { perm:"edit",   fallback:null },
		}
	}
}

// go is from userDb; waits for database to be ready.
if( withLoader ) go.then( ()=>{
	const port = Number(process.env.LOGIN_PORT) || Number(process.env.PORT) || Number(process.argv[2])||8600 ;
	const serverOpts = { port ,
		resourcePath,
		npmPath,
 //               cert : certChain,
 //               key : certKey
		};
	//console.log( "serving from?", serverOpts );
	if( config.certPath ) Object.assign( serverOpts, { 
				 cert :disk.read( config.certPath + "/cert.pem" ).toString()
				, key : disk.read( config.certPath + "/privkey.pem" ).toString()
				, ca : disk.read( config.certPath + "/fullchain.pem" ).toString()
			} );

       openLoginServer( 		serverOpts );
} );
//else {
//	function doNothing() { setTimeout( doNothing, 10000000 ); } doNothing();
//}


UserDb.on( "pickSash", ( { user, choices } )=>{
	for( let state of l.states ) {
		if( state.user === user && !state.picking ) {
			state.picking = true;
			const p = { p:null, res:null, rej:null };
			p.p = new Promise( ( res, rej )=>{ p.res = res; p.rej = rej; } );
			state.waits.pickSash = p;
			// a client that never answers must not hold the login forever
			const timer = setTimeout( ()=>p.res( null ), 60000 );
			p.p.finally( ()=>{ clearTimeout( timer ); state.picking = false; state.waits.pickSash = null; } );
			state.ws.send( JSOX.stringify( { op:"pickSash"
				, choices: choices.map( ( s )=>( { name:s.name, master:!!s.master
					, badges: ( s.badges || [] ).filter( ( b )=>b && b.tag ).map( ( b )=>b.tag ) } ) ) } ) );
			return p.p;
		}
	}
	debug( "pickSash: no login connection for", user && user.name, "; using the default choice" );
	return null;
} );

function serviceRequestFilter( req, res ) {
	debug( "userDbServer req filter:", req.url );
	if( req.url == "/serviceLogin.mjs" ) {
		let filePath = nearPath + "/../ui"+ req.url;
		if( disk.isDir( filePath ) ) filePath += "/index.html"; 
		if( disk.exists( filePath ) ) {
			const headers = { 'Content-Type': "text/javascript", 'Access-Control-Allow-Origin' : req.connection.headers.Origin };
			//if( contentEncoding ) headers['Content-Encoding']=contentEncoding;
			res.writeHead(200, headers );
			res.end( disk.read( filePath ) );
debug( "--- write head --- " );
			return true;
		}
	}
}

// The login side of this same process asked our (self-registered) "login" service to
// expect a user.  msg is { UID, id, name, sash } from Service.mjs; keep it as the identity
// the profile/admin sockets look up by the key we return (see handleProfile/handleAdmin).
function expectRequest( msg ) {
	const id = sack.Id();
	msg.badges = msg.sash || {};
	// same process as the login side: pick up the User that was just authorized
	msg.user = db.expectedUsers.get( msg.UID ) || null;
	db.expectedUsers.delete( msg.UID );
	l.expect.set( id, msg );
	return id;
}

function openLoginServer( opts, cb )
{
	const server = new UserServer( opts );

	enableLogin( server.server, server.server.app, expectRequest );

	debug( "login serving on " + opts.port );
	// enableLogin() above already opens this server's own service connection to itself
	// (that is where expectRequest is wired).  A second UserDbRemote.open() here made the
	// service register two instances, only one of which answered expect requests, so a
	// login that was routed to the other one never completed.
}


export class UserServer extends Protocol {
	constructor( opts ) {
		super( opts );
		this.on("accept", (ws)=>this.accept(ws) );
		this.on("connect", (ws,myWS)=>this.connect(myWS) );
		const this_ = this;
		// server app is a uexpress instance.
		// where a provider sends the sign-in popup back to
		this.server.app.get( "/auth/callback", (req, res)=>{ providerCallback( req, res ); return true; } );
		// server.server is the websocket itself

		debug( "File handler is a protocol level handler... should only add once?" );
		this.addFileHandler();
	}

	accept(ws){
		if( !ws.headers ) {
			debug( "Incomplete socket request:", ws );
			return false;
		}
		const protocol = ws.headers["Sec-WebSocket-Protocol"];

		//console.log( "accept?", protocol );
		if( protocol === "login" ){
			return true;
		} else if( protocol === "profile" ) {
			return true;
		} else if( protocol === "admin" ) {
			return true;
		} else if( protocol === "userDatabaseClient" ) {
			const parts = ws.url.split( "?" );
			if( parts.length > 1 ) {
				const sid = parts[parts.length-1];
				// this connects to a service by identifier.
				const service = l.services.get(sid);
				if( service ) {
					//this.accept();
					return true;
				} // otherwise it's an invalid connection... 		
			}
			else {
				return true;
			}
		}
		return false;
	}


	connect(ws) {
		const MyWS = ws; // we do get a MyWS in connect.
		//const ws = MyWS.ws;
		const protocol = ws.ws.headers["Sec-WebSocket-Protocol"];
		let user = null;
		// the page that opened this socket; decides which domains' details a profile page is shown
		const pageOrigin = ws.ws.headers["Origin"] || ws.ws.headers["origin"] || "";
		const pageIsOurs = ( ()=>{ try { return !!pageOrigin && new URL( pageOrigin ).host === ( ws.ws.headers["Host"] || ws.ws.headers["host"] ); } catch( err ) { return false; } } )();
		const maySee = ( domain )=>domainVisible( domain, pageOrigin, pageIsOurs ? pageOrigin : null, config.profileOrigins );
		debug( "Connect:", ws.ws.connection.remoteAddress, "protocol:", protocol )
		// start a provider sign-in for the page on this socket; the reply carries where to send the popup
		// the account this connection was offered to merge into its own, until it says yes
		let pendingMerge = null;
		const providerStart = ( id, purpose, hint )=>{
			const scheme = ( config.certPath || process.env.SSL_PATH ) ? "https:" : "http:"; // behind a proxy that adds TLS: set publicUrl
			// a page served by this server says how it was reached, scheme included; otherwise go by the certificates
			const base = ( config.publicUrl && publicAddress( config.publicUrl ) ) || ( pageIsOurs ? pageOrigin : ( scheme + "//" + ( ws.ws.headers["Host"] || ws.ws.headers["host"] ) ) );
			if( !pageOrigin ) return { ok:false, message:"Sign-in with a provider needs a web page." };
			const rec = providers.begin( id, { owner:MyWS.state, origin:pageOrigin, redirect:base.replace( /\/$/, "" ) + "/auth/callback", purpose, hint } );
			if( !rec ) return { ok:false, message:"That sign-in is not offered here." };
			rec.ours = pageIsOurs;
			return { ok:true, url:rec.url, state:rec.state, origin:new URL( rec.redirect ).origin };
		};		ws.state = new LoginState( ws );
		if( protocol === "userDatabaseClient" ) {
			//console.log( "send greeting message, setitng up events" );
			
			ws.on("message", handleService );
			ws.on("close", closeService );
			debug( "sending service fragment" );
			ws.send( serviceMethodMsg );
		} else if( protocol === "admin" ){
			ws.on("message", handleAdmin);
		} else if( protocol === "profile" ){
			ws.on("message", handleProfile);
		} else if( protocol === "userDatabasePeer" ){
			ws.on("message", handlePeer);
			negotiatePeer();
		} else if( protocol === "login" ){
			//console.log( "send greeting message, setting up events" );
			ws.on("message", handleClient);
			ws.send( methodMsg );
		} else 
			return false;

		let unwatch = null; // set while this is a profile page that hears about approvals
		ws.ws.onclose = function(code,reason) {
			//console.log( "Remote closed" );
			cancelFor( ws );
			if( unwatch ) unwatch();
			ws.on("close", [code,reason] );	
			for( let s = 0; s < l.states.length; s++ ) {
				const st = l.states[s];
				if( st.ws === ws ) {
					l.states.splice( s, 1 );
				}
			}
		};

		return true;
		
		function handlePeer( ws, msg_ ) {
			const msg = JSOX.parse( msg_ );
			if( msg.op === "getIndexes" ) {
				const indexes = UserDb.getIndexes();
				ws.send( {op:"indexes:", ids:indexes.ids } );
	
			} else if( msg.op === "getIndexes" ) {
				const indexes = UserDb.getIndexes();
				ws.send( {op:"indexes:", ids:indexes.ids } );
	
			}
			
		}

		function negotiatePeer() {
			// tell peer some information about me?
			// give the peer the script to be my peer?

		}

		async function handleProfile( ws, msg_ ) {
			// first message is the expect key handed out through the login flow
			if( !user ) {
				user = l.expect.get( msg_ );
				if( !user ) {
					ws.send( JSOX.stringify( {op:"badIdentification"}));
					ws.close( 3002, "Bad Identification" );
					return;
				}
				l.expect.delete( msg_ );
				if( user.user && !user.user.guest ) unwatch = watch( ws, user.user );
				try {
					ws.send( JSOX.stringify( await profileSummary( user ) ) );
				} catch( err ) {
					console.log( "profile summary failed:", err );
					ws.send( JSOX.stringify( { op:"profile", name:user.name, editable:false, guest:true, sashes:[], error:"Profile could not be read." } ) );
				}
				return;
			}
			const is_ll = msg_[0] === "\0";
			const msg = is_ll?JSOX.parse( msg_.substr(1) ):JSOX.parse( msg_ );
			if( is_ll && msg.op === "get" ){
				if( msg.url ){
					const res = getResource( msg.url, null, user );
					ws.send( JSOX.stringify( {op:"GET", id:msg.id, res:res } ) );
				}
				else
					ws.send( JSOX.stringify( {op:"GET", id:msg.id, res:{code:0,content:"bad request",contentType:"text/plain"} } ) );
				return true;
			}
			const reply = ( r )=>ws.send( JSOX.stringify( Object.assign( {op:"result", id:msg.id}, r ) ) );
			const account = user.user; // real User when the login server is also the profile host
			if( msg.op === "getProfile" ) {
				try { ws.send( JSOX.stringify( await profileSummary( user ) ) ); }
				catch( err ) { console.log( "profile summary failed:", err ); reply( { ok:false, error:"Profile could not be read." } ); }
				return true;
			}
			if( !account ) {
				reply( { ok:false, error:"Profile editing is only available on the login server that holds the account." } );
				return true;
			}
			try {
				switch( msg.op ) {
				case "setName": {
					const name = String( msg.name || "" ).trim();
					if( name.length < 3 ) return reply( { ok:false, error:"Display name must be at least 3 characters." } );
					if( name.includes( "\u{FEFF}" ) ) return reply( { ok:false, error:"Display name contains a reserved character." } );
					if( account.guest ) return reply( { ok:false, error:"Guest accounts keep the name they logged in with." } );
					if( name !== account.name && await UserDb.getUser( name ) ) return reply( { ok:false, error:"That display name is already in use." } );
					const old = account.name;
					account.name = name;
					await account.store();	// also indexes the new name
					if( old !== name ) l.nameIndexDelete( old );
					user.name = name;
					return reply( { ok:true, name } );
				}
				case "providerStart": {
					if( account.guest ) return reply( { ok:false, error:"Guest accounts cannot add a sign-in." } );
					const r = providerStart( msg.provider, "link" );
					return reply( r.ok ? r : { ok:false, error:r.message } );
				}
				case "providerFinish": {
					const rec = providers.take( msg.code, MyWS.state );
					if( !rec || rec.purpose !== "link" ) return reply( { ok:false, error:"That sign-in was not completed." } );
					const holder = await survivor( await settle( await db.identity.get( identityKey( rec.identity ) ) ) );
					const others = !!holder && holder !== account && holder.userId !== account.userId;
					if( ( others || !holder ) && providerMade( account ) ) {
						// proven, and kept as a thing to do: it is linked when this account takes a name
						const i = rec.identity;
						if( !( account.todoLinks instanceof Array ) ) account.todoLinks = [];
						if( !account.todoLinks.find( ( t )=>identityKey( t ) === identityKey( i ) ) )
							account.todoLinks.push( { provider:i.provider, sub:i.sub, email:i.email, name:i.name, label:i.label, at:new Date() } );
						await account.store();
						return reply( { ok:false, needAccount:true, label:i.label, error:needAccountText } );
					}
					if( others ) {
						// they have just signed in to that account too, so it is theirs to merge
						pendingMerge = { other:holder, ident:rec.identity, expires:Date.now() + 5 * 60 * 1000 };
						return reply( { ok:false, merge:true, other:holder.name, label:rec.identity.label
							, error:"That " + rec.identity.label + " sign-in already opens another account (" + holder.name + ")." } );
					}
					const r = await linkIdentity( account, rec.identity );
					return reply( r.ok ? { ok:true, provider:rec.identity.provider, label:rec.identity.label } : r );
				}
				case "mergeStart": {
					// by the other account's name and password
					if( account.guest ) return reply( { ok:false, error:"Guest accounts cannot be merged." } );
					if( providerMade( account ) ) return reply( { ok:false, needAccount:true, error:needAccountText } );
					const other = await survivor( await settle( await UserDb.getUser( String( msg.account || "" ) ) ) );
					if( !other || other.guest || other.passwordless || !msg.password || other.pass !== msg.password )
						return reply( { ok:false, error:"No account matches that name and password." } );
					if( other === account || other.userId === account.userId ) return reply( { ok:false, error:"That is this account." } );
					pendingMerge = { other, ident:null, expires:Date.now() + 5 * 60 * 1000 };
					return reply( { ok:true, merge:true, other:other.name } );
				}
				case "mergeAccount": {
					const p = pendingMerge;
					pendingMerge = null;
					if( !p || p.expires < Date.now() ) return reply( { ok:false, error:"Nothing is waiting to be merged; start again." } );
					const r = await mergeAccounts( account, p.other );
					if( !r.ok ) return reply( r );
					if( p.ident ) await linkIdentity( account, p.ident );
					return reply( { ok:true, merged:p.other.name } );
				}
				case "unify": {
					// a provider-made account takes an account name and display name of its own: a new
					// account is made under those names and this one, with whatever waits to be linked, joins it
					if( account.guest || !providerMade( account ) ) return reply( { ok:false, error:"This account already has a name of its own." } );
					const acct = String( msg.account || "" ).trim(), name = String( msg.name || "" ).trim();
					if( acct.length < 3 || name.length < 3 ) return reply( { ok:false, error:"Account name and display name must be at least 3 characters." } );
					if( acct.includes( "\u{FEFF}" ) || name.includes( "\u{FEFF}" ) ) return reply( { ok:false, error:"That name contains a reserved character." } );
					if( await db.account.get( acct ) || await db.name.get( acct ) ) return reply( { ok:false, error:"That account name is already in use." } );
					if( name !== account.name && ( await db.name.get( name ) || await db.account.get( name ) ) ) return reply( { ok:false, error:"That display name is already in use." } );
					const r = await unify( account, acct, name, msg.password );
					if( !r.ok ) return reply( r );
					// everything open as the old account is now open as the new one
					for( const st of l.states ) if( st.user === account ) st.user = r.account;
					user.user = r.account;
					user.name = r.account.name;
					if( unwatch ) { unwatch(); unwatch = watch( ws, r.account ); }
					return reply( { ok:true, account:r.account.account, name:r.account.name, linked:r.linked, failed:r.failed } );
				}
				case "dropLink": {
					const had = ( account.todoLinks || [] ).length;
					account.todoLinks = ( account.todoLinks || [] ).filter( ( t )=>t.provider !== msg.provider );
					if( account.todoLinks.length !== had ) await account.store();
					return reply( { ok:true } );
				}
				case "unlinkProvider": {
					const list = account.identities || [];
					const mine = list.filter( ( i )=>i.provider === msg.provider );
					if( !mine.length ) return reply( { ok:false, error:"That sign-in is not on this account." } );
					if( account.passwordless && mine.length === list.length )
						return reply( { ok:false, error:"Set a password first, or this account could not be opened again." } );
					for( const i of mine ) db.identity.delete( identityKey( i ) );
					account.identities = list.filter( ( i )=>i.provider !== msg.provider );
					await account.store();
					return reply( { ok:true } );
				}
				case "setPassword": {
					// client sends SaltyRNG.id() hashes, the same as login/create do
					if( account.guest ) return reply( { ok:false, error:"Guest accounts have no password." } );
					if( !msg.password ) return reply( { ok:false, error:"A new password is required." } );
					// an account a provider sign-in made has a password nobody knows; the first one is set freely
					if( !account.passwordless && account.pass !== msg.current ) return reply( { ok:false, error:"Current password does not match." } );
					account.passwordless = false;
					account.pass = String( msg.password );
					await account.store();
					return reply( { ok:true } );
				}
				case "setEmail": {
					// email arrives hashed; the server never sees the address itself
					if( account.guest ) return reply( { ok:false, error:"Guest accounts have no recovery email." } );
					if( !msg.email ) return reply( { ok:false, error:"An email is required." } );
					if( account.pass !== msg.current ) return reply( { ok:false, error:"Current password does not match." } );
					const other = await User.getEmail( msg.email );
					if( other && other !== account ) return reply( { ok:false, error:"That email is already registered." } );
					const old = account.email;
					account.email = String( msg.email );
					await account.store();
					if( old && old !== account.email ) l.emailIndexDelete( old );
					return reply( { ok:true } );
				}
				case "setServiceData": {
					// the user changing what a domain's services keep about them
					if( account.guest ) return reply( { ok:false, error:"Guest accounts keep no details." } );
					const section = ( await serviceSections( account ) ).find( ( x )=>x.domain === msg.domain );
					if( !section ) return reply( { ok:false, error:"Nothing is kept for that site here." } );
					const patch = userPatch( section.allFields, msg );
					if( patch.error ) return reply( { ok:false, error:patch.error } );
					// each field's value goes to the record of its own level
					let rev = section.rev;
					for( const part of splitPatch( section.allFields, patch ) ) {
						const asker = { domain:section.domain, org:section.org, service:part.service };
						const base = await ServiceData.ensure( account, section.domain, asker );
						const record = await base.level( part.scope, asker );
						if( !record ) return reply( { ok:false, error:"Nothing is kept at that level for this site." } );
						const result = await record.apply( part );
						if( !result.ok ) return reply( { ok:false, error:result.error, conflict:!!result.conflict } );
						if( part.scope === "domain" ) rev = result.rev;
						dataChanged( asker, part.scope, base.UID, record, null );
					}
					return reply( { ok:true, domain:section.domain, rev } );
				}
				case "approve":
				case "deny": {
					if( !account || account.guest ) return reply( { ok:false, error:"Guests cannot settle requests." } );
					return reply( await decide( String( msg.request ), account, msg.op === "approve" ) );
				}
				case "createSash": {
					const m = await managedService( account, msg.domain, msg.service );
					if( !m ) return reply( { ok:false, error:"You do not manage that service." } );
					const blocked = await cannotHandOut( account, m.service, msg.badges, [] );
					if( blocked ) return reply( { ok:false, error:"You do not hold " + blocked + " to give it out." } );
					const sash = await m.service.createSash( msg.name );
					if( msg.badges && msg.badges.length ) await m.service.setSashBadges( sash, msg.badges );
					return reply( { ok:true, name:sash.name } );
				}
				case "setSashBadges": {
					const m = await managedService( account, msg.domain, msg.service );
					if( !m ) return reply( { ok:false, error:"You do not manage that service." } );
					const sash = await m.service.getSashByName( msg.sash );
					if( !sash ) return reply( { ok:false, error:"No sash named " + msg.sash + "." } );
					const blocked = await cannotHandOut( account, m.service, msg.badges, sash.badges );
					if( blocked ) return reply( { ok:false, error:"You do not hold " + blocked + " to give it out." } );
					await m.service.setSashBadges( sash, msg.badges );
					return reply( { ok:true } );
				}
				case "grantSash": {
					const m = await managedService( account, msg.domain, msg.service );
					if( !m ) return reply( { ok:false, error:"You do not manage that service." } );
					const sash = await m.service.getSashByName( msg.sash );
					if( !sash ) return reply( { ok:false, error:"No sash named " + msg.sash + "." } );
					const target = msg.account && await UserDb.getUser( String( msg.account ) );
					if( !target ) return reply( { ok:false, error:"No user found by that account or display name." } );
					const added = await target.addSash( sash );
					return reply( { ok:true, name:target.name, already:!added } );
				}
				case "revokeSash": {
					const m = await managedService( account, msg.domain, msg.service );
					if( !m ) return reply( { ok:false, error:"You do not manage that service." } );
					const sash = await m.service.getSashByName( msg.sash );
					if( !sash ) return reply( { ok:false, error:"No sash named " + msg.sash + "." } );
					const target = msg.account && await UserDb.getUser( String( msg.account ) );
					if( !target ) return reply( { ok:false, error:"No user found by that account or display name." } );
					if( target === account && sash.master ) return reply( { ok:false, error:"Have another master account take your master sash; you cannot drop your own." } );
					const removed = await target.removeSash( sash );
					return reply( { ok:true, name:target.name, removed } );
				}
				case "getUserSashes": {
					// which of this service's sashes one user wears; for the assignment view
					const m = await managedService( account, msg.domain, msg.service );
					if( !m ) return reply( { ok:false, error:"You do not manage that service." } );
					const target = msg.account && await UserDb.getUser( String( msg.account ) );
					if( !target ) return reply( { ok:false, error:"No user found by that account or display name." } );
					const worn = [];
					for( let i = 0; i < target.sashes.length; i++ ) {
						let w = target.sashes[i];
						w = target.sashes[i] = await settle( w );
						if( w && w.sash && !( "badges" in w ) ) w = target.sashes[i] = w.sash;
						if( w && sameService( await settle( w.service ), m.service ) ) worn.push( w.name );
					}
					return reply( { ok:true, name:target.name, guest:!!target.guest, sashes:worn } );
				}
				default:
					console.log( "unhandled profile message:", msg );
					return reply( { ok:false, error:"Unknown operation: " + msg.op } );
				}
			} catch( err ) {
				console.log( "profile operation failed:", msg.op, err );
				reply( { ok:false, error:"Operation failed." } );
			}
		}

		// the account's sash for (domain, service), if it lets them manage that service's sashes
		// Managing a service's sashes is not enough to hand out a grant badge: the first
		// grant badge being added that this account could not use itself, or null.
		async function cannotHandOut( account, service, tags, has ) {
			const had = [];
			for( let b of ( has || [] ) ) { b = await settle( b ); if( b && b.tag ) had.push( b.tag ); }
			for( const tag of ( tags || [] ) ) {
				if( !isGrantTag( tag ) || had.includes( tag ) ) continue;
				const kind = ( tag === grantTag.instance ) ? "instance" : tag.startsWith( "grant-service:" ) ? "service" : "domain";
				const domain = service.domain, org = domain && domain.org;
				// only the badges that name this service's own domain and organization exist here
				if( kind === "service" && tag !== grantTag.service( domainName( domain ) ) ) return tag;
				if( kind === "domain" && ( !org || tag !== grantTag.domain( org.name ) ) ) return tag;
				if( ( kind === "domain" && !org ) || !( await mayGrant( account, kind, { service, domain, org } ) ) ) return tag;
			}
			return null;
		}

		async function managedService( account, domain, serviceName ) {
			for( let sash of account.sashes ) {
				sash = await settle( sash );
				if( sash && sash.sash && !( "badges" in sash ) ) sash = sash.sash;
				if( !sash ) continue;
				const service = await settle( sash.service );
				if( !service ) continue;
				if( service.name !== serviceName || domainName( service.domain ) !== domain ) continue;
				if( await service.canManage( sash ) ) return { sash, service };
			}
			return null;
		}

		// What the services of each domain keep about this account, for the domains this page
		// may see: the declared fields and their values.  A domain shows up once the account
		// wears a sash of one of its services, and one of those services declared fields.
		async function serviceSections( account ) {
			const byDomain = new Map();
			for( let sash of account.sashes ) {
				sash = await settle( sash );
				if( sash && sash.sash && !( "badges" in sash ) ) sash = sash.sash;
				if( !sash ) continue;
				const service = await settle( sash.service );
				const domain = service && domainName( service.domain );
				if( !domain || !maySee( domain ) ) continue;
				let entry = byDomain.get( domain );
				if( !entry ) byDomain.set( domain, entry = { domain, org:orgName( service ), services:[], profiles:[] } );
				if( entry.services.includes( service.name ) ) continue;
				entry.services.push( service.name );
				entry.profiles.push( service.profile );
			}
			const sections = [];
			for( const entry of byDomain.values() ) {
				const allFields = mergeFields( entry.profiles, entry.services );
				if( !allFields.length ) continue;
				const record = await ServiceData.get( ServiceData.uid( account, entry.domain ) );
				// one set of values for the page, each read from the record of its field's level
				const values = {};
				for( const field of allFields ) {
					const from = record && await record.level( field.scope, { domain:entry.domain, org:entry.org, service:field.service } );
					if( from && field.key in from.data ) values[field.key] = from.data[field.key];
				}
				const view = userView( allFields, values );
				if( !view.fields.length ) continue;
				sections.push( { domain:entry.domain, org:entry.org, services:entry.services, allFields, fields:view.fields, data:view.data, rev: record ? record.rev : 0 } );
			}
			return sections;
		}

		// what the profile page gets to show: never the hashes, never the ids
		async function profileSummary( expected ) {
			const account = expected.user;
			const sashes = [];
			if( account ) for( let sash of account.sashes ) {
				sash = await settle( sash );
				if( sash && sash.sash && !( "badges" in sash ) ) sash = sash.sash;
				if( !sash ) continue;
				const badges = [];
				// a master sash carries every badge its service defines
				let badgeList = sash.badges || [];
				if( sash.master && sash.service && sash.service.masterSash ) {
					const ms = await settle( sash.service.masterSash );
					if( ms && ms.badges && ms.badges.length ) badgeList = ms.badges;
				}
				for( let badge of badgeList ) {
					badge = await settle( badge );
					if( badge ) badges.push( { tag:badge.tag, name:badge.name } );
				}
				const service = await settle( sash.service );
				const entry = { name:sash.name, master:!!sash.master, badges, service: service ? { domain:domainName( service.domain ), name:service.name } : null, manage:false };
				if( service && await service.canManage( sash ) ) {
					entry.manage = true;
					const master = await service.allSashes();
					const ms = master.find( ( x )=>x.master );
					entry.serviceBadges = ( ms ? ms.badges : [] ).map( ( b )=>( { tag:b.tag, name:b.name, description:b.description } ) );
					entry.serviceSashes = master.map( ( x )=>( { name:x.name, master:!!x.master, isDefault: sameSash( x, service.defaultSash ), badges: x.badges.map( ( b )=>b.tag ) } ) );
				}
				sashes.push( entry );
			}
			let services = [];
			if( account && !account.guest ) try {
				services = ( await serviceSections( account ) ).map( ( x )=>( { domain:x.domain, services:x.services, fields:x.fields, data:x.data, rev:x.rev } ) );
			} catch( err ) { console.log( "service details could not be read:", err ); }
			return { op:"profile"
				, services
				, allDomains: pageIsOurs // false: this page only sees its own site's details
				, name: account ? account.name : expected.name
				, account: account ? account.account : null
				, guest: account ? !!account.guest : true
				, hasEmail: !!( account && account.email )
				, passwordless: !!( account && account.passwordless )
				// made by a provider sign-in: it needs a name of its own before anything is linked to it
				, providerMade: providerMade( account )
				, todo: ( ( account && account.todoLinks ) || [] ).map( ( t )=>( { provider:t.provider, label:t.label, as:t.email || t.name || "" } ) )
				, linked: ( ( account && account.absorbed ) || [] ).filter( ( a )=>a.name ).map( ( a )=>( { name:a.name } ) )
				// every sign-in offered here, and which of them already open this account
				// registrations waiting for someone like this account to let them in
				, approvals: account ? await pendingFor( account ) : []
				, providers: ( account && !account.guest ) ? providers.list().map( ( p )=>{
					const mine = ( account.identities || [] ).find( ( i )=>i.provider === p.id );
					return { id:p.id, label:p.label, icon:p.icon, linked:!!mine, as: mine ? ( mine.email || mine.name || "" ) : "" };
				} ) : []
				, created: account ? account.created : null
				, editable: !!account
				, sashes };
		}

		function handleAdmin( ws, msg_ ) {
			//console.log( 'admin Socket message:', msg );
			if( !user ) {
				user = l.expect.get( msg_ );
				if( !user ) {
					ws.send( JSOX.stringify( {op:"badIdentification"}));
					ws.close( 3003, "Bad Identification" );
					return;
				}else
					l.expect.delete( msg_ );
			}else {
				const is_ll = msg_[0] === "\0";
				const msg = is_ll?JSOX.parse( msg_.substr(1) ):JSOX.parse( msg_ );
				if( is_ll && msg.op === "get" ){
					//, {op:"get", url:url, id:newEvent.id } );
					if( msg.url ){
			                	const res = getResource( msg.url, null, user );
						ws.send( JSOX.stringify( {op:"GET", id:msg.id, res:res } ) );
					}
					else
						ws.send( JSOX.stringify( {op:"GET", id:msg.id, res:{code:0,content:"bad request",contentType:"text/plain"} } ) );
					return true;
				}
				else if( msg.op === "" ){
					if( !user.badges.edit ) {

					}else {

					}
				}
			}
		}

		function doAuthorize( ws, msg ) {
			// msg.addr
			// msg.key
			
		}

		function closeService(code,reason ) {
			
		}

		function handleService( ws, msg_ ) {
			debug( "MSG:", msg_ );
			const msg = JSOX.parse( msg_ );
			//console.log( 'userLocal message:', msg );
			if( msg.op === "register" ) {
				//console.log( "This will be a pending service registration");
				handleServiceMsg( ws, msg, MyWS.state );
				//ws.send( methodMsg );
			} else if( msg.op === "expect" ) {
				// user connection expected on this connection...
				UserDb.grant( msg.id, msg.key, msg.addr );
			} else if( msg.op === "getData" || msg.op === "setData" ) {
				serviceData( MyWS, msg );
			} else {
				console.log( "unhandled client admin/profile message:", msg_ );
			}
		}

		function handleClient( ws, msg_ ) {
			ws = MyWS;
			debug( "MSG:", msg_ );
			const msg = JSOX.parse( msg_ );
			debug_messages_ && console.trace( 'UserDbServer message:', msg );
			try {
				if( msg.op === "hello" ) {
					//ws.send( methodMsg );
				} else if( msg.op === "newClient" ){
					if( track_unique_identifiers )
						newClient( ws, msg );
					else debug( "Not tracking client identifiers, don't send server generated devkey...", msg );
				} else if( msg.op === "request" ){
					getUserService( ws, msg );
				} else if( msg.op === "service" ){
					getUserService( ws, msg );
				} else if( msg.op === "login" ){
					if( msg.google ) {
						doLogin( ws, msg, true );
					}else
						doLogin( ws, msg, false );
				} else if( enable_reconnect && msg.op === "resume" ){
					resume( ws, msg );
				} else if( msg.op === "logout" ){
					if( ws.state.user ) UserDb.forgetContinue( ws.state.user );
					ws.state.user = null;
				} else if( msg.op === "device" ){
					addDevice( ws, msg );
				} else if( msg.op === "guest" ){
					guestLogin( ws, msg );
				} else if( msg.op === "authorize" ){
					doAuthorize( ws, msg );
				} else if( msg.op === "Login" ){
					ws.send( JSON.stringify( { op:"login", success: true } ));
				} else if( msg.op === "create" ){
					doCreate( ws, msg );
				} else if( msg.op === "pickSash" ){
					pickedSash( ws, msg );
				} else if( msg.op === "providers" ){
					ws.send( JSON.stringify( { op:"providers", id:msg.id, list:providers.list() } ) );
				} else if( msg.op === "providerStart" ){
					ws.send( JSON.stringify( Object.assign( { op:"providerStart", id:msg.id }, providerStart( msg.provider, "login", msg.hint ) ) ) );
				} else if( msg.op === "providerFinish" ){
					providerLogin( ws, msg );
				} else {
					// this is handled other places...
					if( msg.op === 'get' ) ;
					else
						console.log( "Unhandled message:", msg );
				}
			} catch(err) {
				console.log( "Something bad happened processing a message:", err );
			}
		};

	}

		
}

	
	//console.table( disk.dir() );

	class ServiceConnection {
		serviceId = sack.Id();
		ws = null;
		constructor() {
		}
	}

	function setKey( f, ws, val ) {
		if( !f || f === "undefined") {
			f = sack.Id();
			debug( 'sending new id', f );
			ws.send( `{"op":"set","value":"${val}","key":${JSON.stringify(f)}}` );
		}
		return f;
	}

	function sendKey( ws, val, f ) {
		ws.send( `{"op":"set","value":"${val}","key":${JSON.stringify(f)}}` );
	}


	async function guestLogin( ws, msg ){

		if( track_unique_identifiers ) {
			let isClient = await UserDb.getIdentifier( msg.clientId );
		
			if( !isClient ) {
				// happens from bleedover with local dev testing...
				// happens changing working directory from one place to another.
				isClient = await UserDb.makeIdentifier( msg.clientId );
				//console.log( "didn't know the client... creating anyway", msg.clientId, msg );
				//ws.send( JSON.stringify( { op:"login", success: false, ban: true, id:msg.id } ) );
				//return;
			}

			const useClient = isClient;
		}

		// 👻 or 😊 
		if( msg.user.includes( "\u{FEFF}" ) ) {
			console.log( "Includes bad character" );
			ws.send( JSON.stringify( { op:"guest", success: false, name:true, id:msg.id } ));
			return;
		}
		//msg.deviceId = setKey( msg.deviceId,ws,"deviceId" );
		const name = "\u{FEFF}👻" + msg.user;
		//console.log( "Userdb Get User with:", name );
		const user = ( await UserDb.getUser( name ) ) || 
				(await User.addUser( name, /*account*/sack.Id(), /*email*/sack.Id()+"@d3x0r.org", "password" ) );

		//console.log( "user:", user );
		if( user ) {
			//if( user.unique.key !== msg.clientId )
			//	sendKey( ws, "clientId", user.unique.key ); // re-identify (leak association?)

			//console.log( "User is set in the client's ws.state (but not the services..." );
			ws.state.user= user;
			ws.send( JSON.stringify( { op:"guest", success: true, id:msg.id, name } ));
			{
				const key = sack.Id();
				UserDb.saveContinue( user, key );
				ws.send( JSON.stringify( {op:"set", value:"resume", key }));
			}
			return;
		}
		//console.log( "sending false" );
		//console.log( "guest password failure" );
		ws.send( JSON.stringify( { op:"guest", success: false, id:msg.id } ));
	}

	async function resume( ws, msg ){
		const user = await survivor( await settle( await UserDb.resume( msg.uid ) ) );
		if( user ) {
			// they had the resume key, so password/email/etc are them... 
			ws.state.user = user;

			// login could be replayed instead?
			ws.send( JSON.stringify( { op:"resume", name:user.name, success: true, id:msg.id } ));
			{
				const key = sack.Id();
				UserDb.saveContinue( user, key );
				ws.send( JSON.stringify( {op:"set", value:"resume", key }));
			}
		}
		else {
			debug( "Resume ID didn't match a user?", msg );
			ws.send( JSON.stringify( { op:"resume", success: false, id:msg.id } ));
		}
	}

	async function doLogin( ws, msg, google ){
		if( track_unique_identifiers ) {
			const isClient = await UserDb.getIdentifier( msg.clientId );
			// just need SOME clientID.
			if( !isClient ) {
				console.log( "Login could not find the client by identifer:", msg );
				ws.send( JSON.stringify( { op:"login", success: false, ban: true, id:msg.id } ) );
				return;
			}
			//console.log( "login:", msg );
			//console.log( "client:", isClient );
		}
		//console.log( 'waiting for a user forever?')
		const user = await UserDb.getUser( msg.account );
		debug( "user:", google, user );
		let externalCheckOk = false;
		if( client && google ) {
			// Only what Google signed counts.  The token must be for this application, and it
			// only opens the account named by the address Google vouches for; what the client
			// says about itself (msg.jwt, msg.account) is not evidence of anything.
			try {
				const ticket = await client.verifyIdToken( {
					idToken: msg.cred,
					audience: ( config.google && config.google.clientId ) || GOOGLE_CLIENT_ID,
				} );
				const payload = ticket.getPayload();
				const email = payload && payload.email_verified && payload.email;
				if( user && email && "string" === typeof user.account
				  && user.account.toLowerCase() === String( email ).toLowerCase() )
					externalCheckOk = true;
				else
					console.log( "Google sign-in refused: token is not for the requested account" );
			} catch( err ) {
				console.log( "Google sign-in refused:", err && err.message || err );
			}
		}
		/*
		if( user && user.unique !== isClient ) {
			// save meta relation that these clients used the same localStorage
			// reset client Id to this User.
			//console.log( "User Doing Login with another client:", user, user.unique );
			if( user.unique.key !== isClient.key )
				sendKey( ws, "clientId", user.unique.key );
			else debug( "unique is not yet UNIQUE..."
					, user.unique.id, isClient.id, user.unique.key, isClient.key );
			// force deviceId to null?
			//msg.deviceId = null; // force generate new device for reversion
		}
		*/

		//console.log( "user:", user, msg.password );
		if( !externalCheckOk && ( !user || user.pass !== msg.password ) ) {
			console.log( "No User or Bad password");
			ws.send( JSON.stringify( { op:"login", success: false, id:msg.id } ) );
			return;
		}
		
		ws.state.user = await survivor( user ); // a merged account's name and password open the one it joined
		ws.state.user.authorize = true; // not guest
		ws.state.login = msg;
		if( enable_device_tracking ) {
			const dev = await user.getDevice( msg.deviceId );
			debug( "dev:", dev );
			if( !dev ) {
				ws.state.login = msg;
				// ask the device to add a device.
				console.log( "Bad device");
				ws.send( JSON.stringify( {op:"login", success:false, device:true, id:msg.id } ) );
				return;
			}
			if( !dev.active ) {
				debug( "inacive state");
				ws.send( JSON.stringify( {op:"login", success:false, inactive:true, id:msg.id } ) );
				return;
			}
		}
		//console.log( "sending false" );
		debug( "Otherwise I guess it's true?" );
		ws.send( JSON.stringify( { op:"login", success: true, id:msg.id, name: user.name } ));
		if( enable_reconnect ) {
			const key = sack.Id();
			UserDb.saveContinue( user, key, msg.deviceId );
			ws.send( JSON.stringify( {op:"set", value:"resume", key }));
		}

	}

	const identityKey = ( i )=>i.provider + ":" + i.sub;
	// an account a provider sign-in made, never given a name of its own: its account name is still
	// that sign-in's key.  It opens with that one sign-in; linking anything more takes a named account.
	const providerMade = ( user )=>!!user && ( user.identities || [] ).some( ( i )=>identityKey( i ) === user.account );
	const needAccountText = "Linking sign-ins takes an account with a name of its own. This one is waiting on your profile: choose an account name there to finish.";

	// is the page that asked for a sign-in one of ours, or a site registered here?
	async function originKnown( rec ) {
		if( rec.ours ) return true;
		const host = originHost( rec.origin );
		if( !host ) return false;
		try { if( host === new URL( rec.redirect ).hostname ) return true; } catch( err ) {} // same machine, another port
		if( config.profileOrigins && ( host in config.profileOrigins ) ) return true;
		const parts = host.split( "." );
		for( let i = 0; i < parts.length - 1; i++ )
			if( await db.domains.get( parts.slice( i ).join( "." ) ) ) return true;
		return false;
	}

	// GET /auth/callback?state=&code=  - the provider sending the popup back
	async function providerCallback( req, res ) {
		const page = ( o )=>{
			res.writeHead( 200, { "Content-Type":"text/html; charset=utf-8", "Cache-Control":"no-store", "Referrer-Policy":"no-referrer" } );
			res.end( callbackPage( o ) );
		};
		let q = null;
		// sack parses the query off the address into req.CGI; a plain server leaves it in req.query
		q = new URLSearchParams( req.CGI && Object.keys( req.CGI ).length ? req.CGI : ( req.query || "" ) );
		if( ![ ...q.keys() ].length ) {
			// nothing in the address: a directly signed identity is waiting after the #
			res.writeHead( 200, { "Content-Type":"text/html; charset=utf-8", "Cache-Control":"no-store", "Referrer-Policy":"no-referrer" } );
			return res.end( relayPage() );
		}
		const state = q.get( "state" ) || "";
		const rec = providers.find( state );
		if( !rec ) {
			console.log( "provider callback for a sign-in this server does not hold:", state.slice( 0, 6 ), "with", [ ...q.keys() ].join( "," ) );
			return page( { origin:"", state, error:"This sign-in has expired; close this window and start again." } );
		}
		// asked again for one already answered (a reload, or something fetching the address twice):
		// the same page again; the code in it still only works once, for the socket that started this
		if( rec.code )
			return page( { origin:rec.origin, state, code:rec.code, ask:!( await originKnown( rec ) ), who:rec.identity.email || rec.identity.name } );
		if( !q.get( "code" ) && !q.get( "id_token" ) )
			return page( { origin:rec.origin, state, error: q.get( "error" ) === "access_denied" ? "Sign-in cancelled." : "The sign-in was not completed." } );
		try {
			await providers.complete( state, q.get( "code" ), q.get( "id_token" ) );
			page( { origin:rec.origin, state, code:rec.code, ask:!( await originKnown( rec ) )
			      , who:rec.identity.email || rec.identity.name } );
		} catch( err ) {
			console.log( "provider sign-in failed:", err && err.message || err );
			page( { origin:rec.origin, state, error:( err && err.message ) || "The sign-in was not completed." } );
		}
	}

	// the recovery-email index holds SaltyRNG.id( address as typed )
	async function accountByEmail( email ) {
		for( const e of new Set( [ email, email.toLowerCase() ] ) ) {
			const u = await settle( await User.getEmail( sack.SaltyRNG.id( e ) ) );
			if( u ) return u;
		}
		return null;
	}

	// an account that was merged into another opens that one
	async function survivor( user ) {
		for( let n = 0; user && user.merged && n < 8; n++ ) user = await settle( await db.account.get( user.merged ) );
		return user || null;
	}

	// `from` becomes part of `into`.  Its sign-ins and its name and password open `into`; its sashes
	// are worn by `into` (two for one service: the person is asked which, as always); what it started
	// is `into`'s to approve; what services kept against it is brought in by ServiceData, a domain
	// at a time.  It cannot be undone.
	async function mergeAccounts( into, from ) {
		if( !into || !from || into === from || into.userId === from.userId ) return { ok:false, error:"That is this account." };
		if( into.guest || from.guest ) return { ok:false, error:"Guest accounts cannot be merged." };
		if( from.merged || into.merged ) return { ok:false, error:"That account has already been merged." };
		if( !( into.identities instanceof Array ) ) into.identities = [];
		// the index still names `from` for these; survivor() leads on from there
		for( const i of from.identities || [] )
			if( !into.identities.find( ( x )=>identityKey( x ) === identityKey( i ) ) ) into.identities.push( i );
		for( let sash of from.sashes || [] ) {
			sash = await settle( sash );
			if( sash && sash.sash && !( "badges" in sash ) ) sash = sash.sash;
			if( !sash ) continue;
			// every one is kept: two for one service is the person's to choose between, each time
			await into.addSash( sash );
		}
		for( const d of from.devices || [] ) into.devices.push( d );
		into.absorbed = [ ...( into.absorbed || [] ), { userId:from.userId, keys:Object.assign( {}, from.keys ), account:from.account, name:from.name }, ...( from.absorbed || [] ) ];
		UserDb.forgetContinue( from );
		from.identities = [];
		from.sashes = [];
		from.devices = [];
		from.absorbed = [];
		from.todoLinks = [];
		from.merged = into.account; // by account name: the account index finds it
		await from.store();
		await into.store();
		// bring in what services kept, now, for every service this account can reach
		for( let sash of into.sashes ) {
			sash = await settle( sash );
			if( sash && sash.sash && !( "badges" in sash ) ) sash = sash.sash;
			const service = sash && await settle( sash.service );
			const domain = service && domainName( service.domain );
			if( !domain ) continue;
			try { await ServiceData.ensure( into, domain, { org:orgName( service ), service:service.name } ); }
			catch( err ) { console.log( "merge: service data could not be brought in for", domain, err ); }
		}
		return { ok:true };
	}

	// A provider-made account takes a name: a new account is made under `acct` / `name`, the
	// provider-made one becomes part of it, and so does every sign-in that was waiting (with the
	// account that sign-in opened, if it had one).  No password means it still opens only by sign-ins.
	async function unify( child, acct, name, password ) {
		const todo = ( child.todoLinks || [] ).slice();
		const parent = new User();
		parent.account = acct;
		parent.name = name;
		parent.email = child.email || "";
		parent.pass = password ? String( password ) : ( sack.Id() + sack.Id() );
		parent.passwordless = !password;
		parent.guest = false;
		const r = await mergeAccounts( parent, child );
		if( !r.ok ) return r;
		const linked = [], failed = [];
		for( const t of todo ) {
			const holder = await survivor( await settle( await db.identity.get( identityKey( t ) ) ) );
			let ok = true;
			if( holder && holder.userId !== parent.userId ) ok = ( await mergeAccounts( parent, holder ) ).ok;
			if( ok ) ok = ( await linkIdentity( parent, t ) ).ok;
			( ok ? linked : failed ).push( t.label || t.provider );
		}
		return { ok:true, account:parent, linked, failed };
	}

	// the services of a domain hear that one of the ids they know a user by now leads to another
	ServiceData.onMerged = ( domain, from, to )=>{
		for( const state of l.states ) {
			if( !state.service || domainName( state.service.domain ) !== domain ) continue;
			try { state.ws.send( JSOX.stringify( { op:"userMerged", from, to } ) ); }
			catch( err ) { console.log( "userMerged send failed:", err ); }
		}
	};

	async function linkIdentity( account, ident ) {
		const key = identityKey( ident );
		const other = await survivor( await settle( await db.identity.get( key ) ) );
		if( other && other !== account && other.userId !== account.userId ) return { ok:false, error:"That " + ident.label + " sign-in already opens another account." };
		if( !( account.identities instanceof Array ) ) account.identities = [];
		if( !account.identities.find( ( i )=>identityKey( i ) === key ) )
			account.identities.push( { provider:ident.provider, sub:ident.sub, email:ident.email, name:ident.name, linked:new Date() } );
		await account.store();
		await db.identity.set( key, account );
		return { ok:true };
	}

	// the login form redeeming a finished provider sign-in: open the account it belongs
	// to, or make one.  It never opens an existing account on the strength of an email
	// address alone; that account's owner adds the sign-in from their profile.
	async function providerLogin( ws, msg ) {
		const fail = ( message )=>ws.send( JSON.stringify( { op:"provider", id:msg.id, success:false, message } ) );
		const rec = providers.take( msg.code, ws.state );
		if( !rec || rec.purpose !== "login" ) return fail( "That sign-in was not completed." );
		const ident = rec.identity;
		let user = await survivor( await settle( await db.identity.get( identityKey( ident ) ) ) );
		if( !user ) {
			if( rec.provider.create === false ) return fail( "No account uses that " + ident.label + " sign-in." );
			const verified = ident.email && ident.emailVerified;
			if( verified && await accountByEmail( ident.email ) )
				return fail( "An account already uses that email address. Sign in with its password, then add " + ident.label + " from your profile." );
			const base = ( ident.name || ( ident.label + " user" ) ).trim().substr( 0, 40 );
			let name = base;
			while( await db.name.get( name ) || await db.account.get( name ) ) name = base + " " + ( 1000 + Math.floor( Math.random() * 9000 ) );
			user = new User();
			user.account = identityKey( ident );
			user.name = name;
			user.email = verified ? sack.SaltyRNG.id( ident.email ) : "";
			user.pass = sack.Id() + sack.Id(); // matches nothing a client can send; see passwordless
			user.passwordless = true;
			user.guest = false;
			await linkIdentity( user, ident );
		}
		ws.state.user = user;
		if( user.guest ) user.authorize = true;
		// hint: the address that signed in, for this browser to offer the provider next time
		ws.send( JSON.stringify( { op:"provider", id:msg.id, success:true, name:user.name, hint:ident.email || undefined } ) );
		if( enable_reconnect ) {
			const key = sack.Id();
			UserDb.saveContinue( user, key );
			ws.send( JSON.stringify( { op:"set", value:"resume", key } ) );
		}
	}

	function validateUsername( n ) {
		if( n.includes === "\u{FEFF}" ) {
			return false;
		}
		return true;
	}

	async function doCreate( ws, msg ) {
		if( !validateUsername( msg.user ) ) {
			console.log( "bad create username");
			ws.send( JSON.stringify( { op:"create", success: false, name:true, id:msg.id } ) );
			return;
		}

		// with hashed email, cannot validate email address.
		const validEMail = true;//await checkEmail( msg.email );
		if( false && !validEMail ) {
			console.log( "bad create email");
			ws.send( JSON.stringify( { op:"create", success: false, email:true, id:msg.id } ) );
			return;
		}
		if( track_unique_identifiers ) {
			const unique = await UserDb.getIdentifier( msg.clientId );//new UniqueIdentifier();
			if( !unique ) {                              
				//console.log( "Resulting with a reset of client ID." );
				ws.send( JSON.stringify( { op:"create", success: false, ban: true, id:msg.id } ) );
				return;
			}
		}

		const oldUser = await User.get( msg.account );
		if( oldUser ) {
			debug( "user Account exists");
			ws.send( JSON.stringify( { op:"create", success: false, account:true, id:msg.id } ) );
			return;
		}

		const oldUser2 = msg.email && (await User.getEmail( msg.email ));
		if( oldUser2 ) {                 
			debug( "create user email exists");
			ws.send( JSON.stringify( { op:"create", success: false, email:true, id:msg.id } ) );
			return;
		}

		const user = await User.addUser( msg.user, msg.account, msg.email, msg.password );
		//console.log( "user created:", user );
		ws.state.user= user;
		ws.state.user.authorize = true;
		// Looks like this should have passed all setup conditions and got created?
		debug( "Success creating user." );
		ws.send( JSON.stringify( {op:"create", success:true, id:msg.id } ) );
	}

	async function addDevice(ws,msg) {
		const user = ws.state.user;
		if( user ) {	
			const dev = await user.addDevice( msg.deviceId, ws.state.user.devices.length < 10?true:false );
			//console.log( "dev:", dev );
			if( !dev.active ) {
				ws.send( JSON.stringify( {op:"device", inactive:true } ) );
				return;
			}
			ws.send( JSON.stringify( { op:"set", value:"deviceId", key:msg.deviceId } ) );
		} else {
			// can't attach a device to not a user.
			console.log( "User Adding device was not found?? Bannable failure.", ws.state );
			// out of sequence - there should be a pending login in need of a device ID.
			//ws.send( JSON.stringify( { op:"device", success: false, ban: true } ) );
		}
		
	}


	function LoginState(ws) {
		this.ws = ws;
		this.client = null;
		this.login = null;
		this.create = null;
		this.user = null;
		this.connected = false;
		this.service = null; // for a service socket: the Service it registered as
		this.picking = false;
		this.waits = {
			pickSash : null,  // 
		}
		l.states.push( this );
	}

	async function newClient(ws,msg) {
		ws.state.client = await UserDb.getIdentifier();
		sendKey( ws, "clientId", ws.state.client.key );
		// get adds now...
		//UserDb.addIdentifier( ws.state.client );
		l.newClients.push( { state:ws.state } );
	}


	// A registered service reading or changing what it keeps against one of its users.
	// Who is asking comes from the service this socket registered as, never from the message.
	// msg.scope picks the level: the domain's record (default), the organization's, or this
	// service's own.
	async function serviceData( ws, msg ) {
		const service = ws.state.service;
		const asker = service ? { domain:domainName( service.domain ), org:orgName( service ), service:service.name } : null;
		let reply;
		try {
			reply = await ( msg.op === "setData" ? serviceSetData( asker, msg ) : serviceGetData( asker, msg ) );
		} catch( err ) {
			console.log( "service data operation failed:", msg.op, err );
			reply = { op:"data", id:msg.id, ok:false, UID:msg.UID, error:"Operation failed." };
		}
		const record = reply.record;
		delete reply.record;
		ws.send( JSOX.stringify( reply ) );
		if( reply.ok && msg.op === "setData" ) dataChanged( asker, reply.scope, msg.UID, record, ws );
	}

	// Tell the connected services that share a record (but the one that made the change)
	// that it changed; also used when the user edits it themself.  A domain's record goes
	// to that domain's services, a service's own to that service's other instances, and an
	// organization's to every service of the organization - each named the user by the UID
	// its own domain knows, since that differs from one domain to the next.
	function dataChanged( asker, scope, UID, record, exceptWs ) {
		for( const state of l.states ) {
			if( !state.service || state.ws === exceptWs ) continue;
			const domain = domainName( state.service.domain );
			let as = UID;
			if( scope === "org" ) {
				if( !asker.org || orgName( state.service ) !== asker.org ) continue;
				as = record.links && record.links.domains && record.links.domains[domain];
				if( !as ) continue; // that domain has never been handed this user
			} else {
				if( domain !== asker.domain ) continue;
				if( scope === "service" && state.service.name !== asker.service ) continue;
			}
			try { state.ws.send( JSOX.stringify( { op:"dataChanged", UID:as, scope, rev:record.rev, data:record.data } ) ); }
			catch( err ) { console.log( "dataChanged send failed:", err ); }
		}
	}
	// the fields a service declares it keeps (service.profile.jsox); kept with the service
	// so the profile editor can draw them when the service is not connected.
	async function syncProfile( srvc, profile ) {
		if( !srvc || profile === undefined || profile === false ) return;
		if( JSOX.stringify( srvc.profile || null ) === JSOX.stringify( profile || null ) ) return;
		srvc.profile = profile || null;
		await srvc.store();
	}

	// With requireApproval, a registration for a service that exists is held here until
	// someone who may grant instances lets it in - unless it comes back with an id this
	// service gave out, came in with the service itself, or is the login server's own.
	async function instanceAllowed( srvc, ws, msg ) {
		if( !config.requireApproval || isAdmitted( ws ) ) return;
		if( msg.sid && srvc.instances.includes( msg.sid ) ) return;
		const address = addressOf( ws );
		if( isOwnService( msg.svc ) && [ "::1", "127.0.0.1", "::ffff:127.0.0.1" ].includes( address ) ) return;
		await new Promise( ( res )=>{
			requestApproval( ws
				, { kind:"instance", org:orgName( srvc ) || ( msg.svc && msg.svc.org ), domain:domainName( srvc.domain ), service:srvc.name
				  , description:msg.svc && msg.svc.description, address, ws }
				, { may:( u )=>mayGrant( u, "instance", { service:srvc } ), approve:()=>res() } );
		} );
	}

	async function handleServiceMsg( ws, msg, state ){
		// msg.org is 'org.jsox' from the client
		// sid is the last SID we assigned.
		//console.log( "Service message:", msg );
		if( msg.sid ) {
			debug( "service is asking to reconnect...", msg.sid );
			// this will wait until a client asks for this service; even on reconnect
			const srvc = await UserDb.getService( ws, msg.svc );
			//console.log( "Service:", srvc );
			await instanceAllowed( srvc, ws, msg );
			await srvc.syncBadges( msg.svc && msg.svc.badges );
			await syncProfile( srvc, msg.svc && msg.svc.profile );
			if( state ) state.service = srvc;
			const inst = srvc.getServiceInstance( msg.sid, ws );
			if( inst ){
				debug( "This is connecting the socket to the active instance..." );
				inst.connect( ws );		
			} else {
				console.log(" THis is adding a new instance for that service; BAD id recovery");
				//console.log( "And no service?", srvc );
				srvc./*service.*/addInstance( ws); // does connect also.
				//inst.connect( ws );
			}
		} 
		else 
		{
			debug( "otherwise find the service (post reg)", msg );
			// msg has addr:[], iaddr:[], loc:(uid), sid:false, op:register
			//       , svc:{badges,description,domain,or,service}
			const svcInst = await  UserDb.getService( ws, msg.svc ).then( async (s)=>{ await instanceAllowed( s, ws, msg ); await s.syncBadges( msg.svc && msg.svc.badges ); await syncProfile( s, msg.svc && msg.svc.profile ); if( state ) state.service = s; return s.addInstance( ws ); } );
			if( svcInst ) {
				// register service finally gets a result... and sends my response.
				debug( "Service resulted, and is an instance?", svcInst );
				ws.send( JSOX.stringify( registerReply( svcInst.sid ) ) );
			}else {
				debug( "service will always exist or this wouldn't run.");
			}
			
			// waiting to be allowed...
		}
	}

	async function getUserService( ws, msg ) {
		// domain, service
		debug_ && console.log( "Calling requestservice", ws.state );
		//console.log( "So this request should have a user..." );
		const inst = await UserDb.requestService( msg.domain, msg.service, ws.state.user );
		debug( "is there an instance? (after promise)", inst );
		if( inst ) {
			//console.log( "Service result:", inst, "for", msg );
			inst.authorize( msg.id, ws.state.user ).then( ( expect )=>{
				//console.log( "Expect should be most of the reply:", expect );
				ws.send( JSOX.stringify( {op:"request", id:msg.id, name:ws.state.user.name, ok:true, svc:expect } ) );
			} );
		} else {
			if( ws.state.forGuest )
				ws.send( JSOX.stringify( {op:"request", id:msg.id, ok:false, noUsers:true } ) );
			else {
				debug( "Sending reply to client that we don't have a service yet?" );
				ws.send( JSOX.stringify( {op:"request", id:msg.id, ok:false, probe:true, approval:isWaiting( msg.domain, msg.service ) } ) );
			}
		}
	}

	function pickedSash( ws, msg ) {
		const state = l.states.find( ( st )=>st.ws === ws );
		const wait = state && state.waits.pickSash;
		if( !wait ) { debug( "pickSash reply with nothing waiting:", msg ); return; }
		if( msg.ok ) wait.res( msg.sash );
		else         wait.res( null ); // declined or failed: fall back rather than fail the login
	}



if( "enableExitSignal" in sack.system ) {
	sack.system.enableExitSignal( process.exit.bind(process,0) );
}
