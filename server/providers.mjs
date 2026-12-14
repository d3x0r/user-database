// "Sign in with ..." providers.
//
// The browser never runs a provider's script.  The login form opens a popup on the
// provider's own sign-in page; the provider sends the popup back to /auth/callback on
// this server, which trades the code for who the person is, and hands the popup a
// one-time code to pass to the page that opened it.  That page's socket (the one that
// asked for the sign-in) redeems the code.  A link to /auth/callback on its own does
// nothing for anybody: the code only goes to the opener, at the origin that asked.
//
// config.jsox:
//   providers: {
//       google:    { clientId:"...", clientSecret:"..." }
//     , microsoft: { clientId:"...", clientSecret:"...", enabled:false }   // configured, not offered
//     , yahoo:     { clientId:"...", clientSecret:"...", create:false }    // only accounts already linked
//     , facebook:  { clientId:"...", clientSecret:"..." }
//     // anything that speaks OpenID Connect, with no code:
//     , works:     { label:"Works account", authorize:"https://.../authorize", token:"https://.../token"
//                  , issuer:"https://...", clientId:"...", clientSecret:"..." }
//   }
// Register <this server>/auth/callback as the redirect address with each provider.
// A provider is offered when it has a clientId and is not `enabled:false`.
//
// Without a clientSecret, a provider that publishes its signing keys (`jwks`; Google does) is
// asked for a signed identity directly instead of a code to trade: nothing secret is needed,
// and the signature is checked here.  `google:{}` uses this server's built-in Google client id
// (or the older `google:{ clientId }` setting) that way.

import {createHash, randomBytes, createPublicKey, verify} from "node:crypto";

// default web client id for Google; providers.google.clientId or config.google.clientId replaces it
export const GOOGLE_CLIENT_ID = "710795352839-q4n1q1ckih9erp8g3qfnifplc6o5mmre.apps.googleusercontent.com";

const known = {
	google: { label:"Google"
		, authorize:"https://accounts.google.com/o/oauth2/v2/auth"
		, token:"https://oauth2.googleapis.com/token"
		, jwks:"https://www.googleapis.com/oauth2/v3/certs"
		, issuer:[ "https://accounts.google.com", "accounts.google.com" ]
		, scope:"openid email profile" },
	microsoft: { label:"Microsoft"
		, authorize:"https://login.microsoftonline.com/common/oauth2/v2.0/authorize"
		, token:"https://login.microsoftonline.com/common/oauth2/v2.0/token"
		// the issuer names the person's own tenant
		, issuer:/^https:\/\/login\.microsoftonline\.com\/[0-9a-f-]+\/v2\.0$/
		, scope:"openid email profile" },
	yahoo: { label:"Yahoo"
		, authorize:"https://api.login.yahoo.com/oauth2/request_auth"
		, token:"https://api.login.yahoo.com/oauth2/get_token"
		, issuer:"https://api.login.yahoo.com"
		, scope:"openid email profile" },
	// not OpenID Connect: no signed identity, ask who the token belongs to
	facebook: { label:"Facebook"
		, authorize:"https://www.facebook.com/v19.0/dialog/oauth"
		, token:"https://graph.facebook.com/v19.0/oauth/access_token"
		, userinfo:"https://graph.facebook.com/me?fields=id,name,email"
		, emailVerified:true // Facebook only returns confirmed addresses
		, pkce:false
		, scope:"public_profile,email" },
};

// The mark shown on each button, as an image address the form can use as it is.
// A provider's config may give its own:  icon:"https://.../mark.svg"
const svg = ( body )=>"data:image/svg+xml;base64," + Buffer.from(
	'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 18 18">' + body + '</svg>' ).toString( "base64" );
const icons = {
	google: svg( '<path fill="#4285F4" d="M17.64 9.2c0-.637-.057-1.251-.164-1.84H9v3.481h4.844c-.209 1.125-.843 2.078-1.796 2.717v2.258h2.908c1.702-1.567 2.684-3.875 2.684-6.615z"/>'
		+ '<path fill="#34A853" d="M9 18c2.43 0 4.467-.806 5.956-2.18l-2.908-2.259c-.806.54-1.837.86-3.048.86-2.344 0-4.328-1.584-5.036-3.711H.957v2.332A8.997 8.997 0 0 0 9 18z"/>'
		+ '<path fill="#FBBC05" d="M3.964 10.71A5.41 5.41 0 0 1 3.682 9c0-.593.102-1.17.282-1.71V4.958H.957A8.996 8.996 0 0 0 0 9c0 1.452.348 2.827.957 4.042l3.007-2.332z"/>'
		+ '<path fill="#EA4335" d="M9 3.58c1.321 0 2.508.454 3.44 1.345l2.582-2.58C13.463.891 11.426 0 9 0A8.997 8.997 0 0 0 .957 4.958L3.964 7.29C4.672 5.163 6.656 3.58 9 3.58z"/>' ),
	microsoft: svg( '<rect x="1" y="1" width="7.5" height="7.5" fill="#F25022"/><rect x="9.5" y="1" width="7.5" height="7.5" fill="#7FBA00"/>'
		+ '<rect x="1" y="9.5" width="7.5" height="7.5" fill="#00A4EF"/><rect x="9.5" y="9.5" width="7.5" height="7.5" fill="#FFB900"/>' ),
	facebook: svg( '<circle cx="9" cy="9" r="9" fill="#1877F2"/>'
		+ '<path fill="#fff" d="M12.4 9.6h-2V16H7.9V9.6H6.5v-2h1.4V6.3c0-1.7.9-2.7 2.7-2.7h1.8v2h-1.2c-.6 0-.8.3-.8.8v1.2h2l-.3 2z"/>' ),
	yahoo: svg( '<rect width="18" height="18" rx="4" fill="#6001D2"/>'
		+ '<path fill="#fff" d="M3.2 5h2.3l1.7 3.5L8.9 5h2.2L7.9 11v3H6v-3L3.2 5zM12.3 5h2.2l-1 5.3h-1.6l.4-5.3z"/><circle cx="12.5" cy="12.6" r="1.2" fill="#fff"/>' ),
};

const b64url =( buf )=>Buffer.from( buf ).toString( "base64" ).replace( /\+/g, "-" ).replace( /\//g, "_" ).replace( /=+$/, "" );
const random = ()=>b64url( randomBytes( 24 ) );

function issuerOk( want, iss ) {
	if( !want ) return true;
	if( want instanceof RegExp ) return want.test( iss );
	if( want instanceof Array ) return want.includes( iss );
	return want === iss;
}

// ---- a signed identity that came by way of the browser ----
const keyCache = new Map(); // jwks address -> { at, keys }
async function keysOf( p, fresh ) {
	const had = keyCache.get( p.jwks );
	if( had && !fresh && Date.now() - had.at < 60 * 60 * 1000 ) return had.keys;
	const r = await fetch( p.jwks, { headers:{ Accept:"application/json" } } );
	const set = await r.json().catch( ()=>null );
	const keys = ( r.ok && set && set.keys instanceof Array ) ? set.keys : [];
	if( keys.length ) keyCache.set( p.jwks, { at:Date.now(), keys } );
	return keys;
}
async function signedBy( p, token ) {
	const parts = String( token ).split( "." );
	if( parts.length !== 3 ) return false;
	let head = null;
	try { head = JSON.parse( Buffer.from( parts[0], "base64url" ).toString( "utf8" ) ); } catch( err ) { return false; }
	if( !head || head.alg !== "RS256" || !head.kid ) return false;
	let jwk = ( await keysOf( p ) ).find( ( k )=>k.kid === head.kid );
	if( !jwk ) jwk = ( await keysOf( p, true ) ).find( ( k )=>k.kid === head.kid ); // the provider changed keys
	if( !jwk || jwk.kty !== "RSA" ) return false;
	try {
		return verify( "RSA-SHA256", Buffer.from( parts[0] + "." + parts[1] ), createPublicKey( { key:jwk, format:"jwk" } )
			, Buffer.from( parts[2], "base64url" ) );
	} catch( err ) { return false; }
}

// who an id token names, once it is known to be meant for this application and this sign-in
function identityOf( p, rec, token ) {
	let c = null;
	try { c = JSON.parse( Buffer.from( String( token ).split( "." )[1], "base64url" ).toString( "utf8" ) ); } catch( err ) {}
	const aud = c && ( c.aud instanceof Array ? c.aud : [ c.aud ] );
	if( !c || !c.sub || !aud.includes( p.clientId ) || c.nonce !== rec.nonce
	  || !( c.exp * 1000 > Date.now() ) || !issuerOk( p.issuer, c.iss ) )
		throw new Error( p.label + " sent an identity this server cannot accept." );
	return { sub:String( c.sub ), email:c.email || null, emailVerified:c.email_verified === true || c.email_verified === "true"
		, name:c.name || c.preferred_username || null };
}

export class Providers {
	#byId = new Map();
	#states = new Map();  // state -> record, from the start of a sign-in until its code is redeemed
	#codes = new Map();   // one-time code -> record
	lifetime = 10 * 60 * 1000;

	constructor( config ) {
		const conf = ( config && config.providers ) || {};
		for( const id of Object.keys( conf ) ) {
			const c = conf[id];
			if( !c || "object" !== typeof c ) continue;
			// the provider's own spelling is accepted too
			const clientId = c.clientId || c.client_id
				|| ( id === "google" && ( ( config.google && config.google.clientId ) || GOOGLE_CLIENT_ID ) ) || null;
			const clientSecret = c.clientSecret || c.client_secret;
			if( c.enabled === false ) continue;
			if( !clientId ) { console.log( "sign-in provider", id, "has no clientId; not offered" ); continue; }
			const p = Object.assign( { id, label:id, scope:"openid email profile", pkce:true, create:true, icon:icons[id] || null }
				, known[id], c, { clientId, clientSecret } );
			// "code": trade a code for the identity (needs the secret, or a provider that takes none);
			// "id_token": the provider signs the identity and hands it over directly
			if( !p.flow ) p.flow = ( !clientSecret && p.jwks ) ? "id_token" : "code";
			if( p.flow === "id_token" && !p.jwks ) { console.log( "sign-in provider", id, "needs a jwks address to be used without a secret; not offered" ); continue; }
			if( !p.authorize || ( p.flow !== "id_token" && !p.token ) ) { console.log( "sign-in provider", id, "needs authorize and token addresses; not offered" ); continue; }
			this.#byId.set( id, p );
		}
	}

	list() { return [...this.#byId.values()].map( ( p )=>( { id:p.id, label:p.label, icon:p.icon } ) ); }
	get( id ) { return this.#byId.get( id ) || null; }

	#sweep() {
		const now = Date.now();
		for( const [ k, r ] of this.#states ) if( r.expires < now ) { this.#states.delete( k ); if( r.code ) this.#codes.delete( r.code ); }
	}

	// owner: whatever asked (a socket's state); only it can redeem the result.
	// origin: the page that asked; the only place the result is handed to.
	// hint: the address the person used last time, so the provider need not ask which account
	begin( id, { owner, origin, redirect, purpose, hint } ) {
		const p = this.get( id );
		if( !p ) return null;
		this.#sweep();
		const rec = { state:random(), provider:p, nonce:random(), verifier:random() + random()
			, owner, origin, redirect, purpose:purpose || "login"
			, expires:Date.now() + this.lifetime, identity:null, code:null };
		this.#states.set( rec.state, rec );
		const direct = p.flow === "id_token";
		const q = new URLSearchParams( { response_type:direct ? "id_token" : "code", client_id:p.clientId, redirect_uri:redirect
			, scope:p.scope, state:rec.state } );
		if( direct || !p.userinfo || p.issuer ) q.set( "nonce", rec.nonce );
		if( p.pkce && !direct ) {
			q.set( "code_challenge", b64url( createHash( "sha256" ).update( rec.verifier ).digest() ) );
			q.set( "code_challenge_method", "S256" );
		}
		if( p.prompt ) q.set( "prompt", p.prompt );
		if( "string" === typeof hint && hint.length < 255 && /^[^\s@]+@[^\s@]+$/.test( hint ) && p.hint !== false ) q.set( "login_hint", hint );
		rec.url = p.authorize + ( p.authorize.includes( "?" ) ? "&" : "?" ) + q.toString();
		return rec;
	}

	// a sign-in that was started and has not timed out, whether or not it has been answered
	find( state ) {
		this.#sweep();
		return this.#states.get( state ) || null;
	}

	pending( state ) {
		this.#sweep();
		const rec = this.#states.get( state );
		return ( rec && !rec.code ) ? rec : null;
	}

	// the provider sent the person back with ?code= ; find out who they are.
	// Resolves with the record, which now carries .identity and a one-time .code.
	// (or, for a provider used without a secret, with a signed id_token)
	async complete( state, code, idToken ) {
		const rec = this.pending( state );
		if( !rec ) throw new Error( "This sign-in has expired; please start again." );
		const p = rec.provider;
		if( p.flow === "id_token" ) {
			// it came through the browser, so the provider's signature is what makes it true
			if( !idToken || !( await signedBy( p, idToken ) ) ) throw new Error( p.label + " sent an identity this server cannot accept." );
			rec.identity = Object.assign( { provider:p.id, label:p.label }, identityOf( p, rec, idToken ) );
			rec.code = random();
			this.#codes.set( rec.code, rec );
			return rec;
		}
		const form = new URLSearchParams( { grant_type:"authorization_code", code, redirect_uri:rec.redirect
			, client_id:p.clientId } );
		if( p.clientSecret ) form.set( "client_secret", p.clientSecret );
		if( p.pkce ) form.set( "code_verifier", rec.verifier );
		const reply = await fetch( p.token, { method:"POST"
			, headers:{ "Content-Type":"application/x-www-form-urlencoded", Accept:"application/json" }, body:form.toString() } );
		const tok = await reply.json().catch( ()=>null );
		if( !reply.ok || !tok ) throw new Error( p.label + " did not accept the sign-in." );

		let who = null;
		if( tok.id_token ) {
			// it came straight from the provider over TLS, in answer to our own secret;
			// what is left to check is that it is meant for this application and this sign-in
			who = identityOf( p, rec, tok.id_token );
		} else if( p.userinfo && tok.access_token ) {
			const r = await fetch( p.userinfo, { headers:{ Authorization:"Bearer " + tok.access_token, Accept:"application/json" } } );
			const c = await r.json().catch( ()=>null );
			const sub = c && ( c.sub || c.id );
			if( !r.ok || !sub ) throw new Error( p.label + " did not say who signed in." );
			who = { sub:String( sub ), email:c.email || null
				, emailVerified:!!c.email && ( p.emailVerified === true || c.email_verified === true ), name:c.name || null };
		} else
			throw new Error( p.label + " did not say who signed in." );

		rec.identity = Object.assign( { provider:p.id, label:p.label }, who );
		rec.code = random();
		this.#codes.set( rec.code, rec );
		return rec;
	}

	// redeem a one-time code; only for the one that started the sign-in
	take( code, owner ) {
		this.#sweep();
		const rec = "string" === typeof code ? this.#codes.get( code ) : null;
		if( !rec || rec.owner !== owner ) return null;
		this.#codes.delete( code );
		this.#states.delete( rec.state );
		return rec;
	}
}

const esc = ( s )=>String( s ).replace( /[&<>"]/g, ( c )=>( { "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" } )[c] );
const js = ( v )=>JSON.stringify( v ).replace( /</g, "\\u003c" );

// A provider that hands the identity over directly puts it after the # of the address, which
// only the browser sees; this page sends it on to the same address as a query.
export function relayPage() {
	return [ '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Sign in</title>'
		, '<style>body{font-family:sans-serif;background:#222;color:#eee;text-align:center;padding:2em 1em}</style></head><body>'
		, '<p id="note">Signing in...</p><script>'
		, 'if( location.hash.length > 1 ) location.replace( location.pathname + "?" + location.hash.slice( 1 ) );'
		, 'else document.getElementById( "note" ).textContent = "Nothing came back from the sign-in; close this window and try again.";'
		, '</script></body></html>' ].join( "\n" );
}

// The page the popup ends on.  It gives the result to the page that opened it and to
// nobody else.  `ask`: the opener is not a site this server knows, so the person
// confirms where they are signing in before anything is handed over.
export function callbackPage( { origin, state, code, error, ask, who } ) {
	const msg = error ? { op:"udb-provider", state, error } : { op:"udb-provider", state, code };
	let host = origin; try { host = new URL( origin ).host; } catch( err ) {}
	return [ '<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
		, '<title>Sign in</title><style>body{font-family:sans-serif;background:#222;color:#eee;text-align:center;padding:2em 1em}'
		, 'button{font-size:1.1em;padding:.5em 1.5em;margin:.5em}</style></head><body>'
		, error ? '<p>' + esc( error ) + '</p>' : '<p id="note">Signing in...</p>'
		, ( !error && ask ) ? '<div id="ask"><p>Sign in to <b>' + esc( host ) + '</b>' + ( who ? ' as <b>' + esc( who ) + '</b>' : '' ) + '?</p>'
			+ '<button id="yes">Continue</button><button id="no">Cancel</button></div>' : ''
		, '<script>'
		, 'const msg=' + js( msg ) + ', origin=' + js( origin ) + ';'
		, 'function send(m){ if( window.opener && origin ){ window.opener.postMessage( m, origin ); window.close(); }'
		, ' else document.getElementById("note") && ( document.getElementById("note").textContent = "This window was not opened by a sign-in form; close it and try again." ); }'
		, ( error || !ask ) ? 'send( msg );'
			: 'document.getElementById("note").textContent="";'
			+ 'document.getElementById("yes").onclick=()=>send( msg );'
			+ 'document.getElementById("no").onclick=()=>send( { op:"udb-provider", state:msg.state, error:"Sign-in cancelled." } );'
		, '</script></body></html>' ].join( "\n" );
}
