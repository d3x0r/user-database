
const ws = this;
//console.log("Extend this websocket:", this);

const SaltyRNGModule = await Import("/node_modules/@d3x0r/srg2/salty_random_generator2.mjs");
const SaltyRNG = SaltyRNGModule.SaltyRNG;
//ws.SaltyRNG = SaltyRNG;

if(true) {
	const clientKey = localStorage.getItem("sack/udb/clientId");
	if (!clientKey) {
		// this is ignored if server doesn't track unique devices
		ws.send(`{op:newClient}`);
	}
}

const l = {
	pending: []
}

ws.resume = function () {
	return new Promise( (res,rej)=>{
		const key = localStorage.getItem( "sack/udb/resume" );
		if( key ) {
			const p = {res,rej,id:SaltyRNG.Id()};
			l.pending.push( p );
			ws.send(`{op:resume,id:${JSON.stringify(p.id)},uid:${JSON.stringify(key)}}`);
		}
		else
			rej();
	} ).then( (arg)=>{
		connector.on( "login", arg )
	} );
}

ws.doLogin = function (user, pass,cred,jwt) {
	//ws.send(
	return new Promise( (res,rej)=>{
		pass = SaltyRNG.id(pass);
		const p = {res,rej,id:SaltyRNG.Id()};
		l.pending.push( p );
		ws.send(`{op:login,id:${JSON.stringify(p.id)},account:${JSON.stringify(user)},password:${JSON.stringify(pass)}${jwt?(",jwt:"+JSON.stringify(jwt)):""}${cred?(",cred:"+JSON.stringify(cred)):""}${(cred&&jwt)?",google:true":""}
	        		,clientId:${JSON.stringify(localStorage.getItem("sack/udb/clientId"))}
                        ,deviceId:${JSON.stringify(localStorage.getItem("sack/udb/deviceId"))} }`);
	} ).then( ( arg )=>{
		//console.log( "login result is?", arg );
		connector.on( "login", arg )
	});

}
ws.doCreate = function (display, user, pass, email, cred,jwt ) {
	//ws.send(
	return new Promise( (res,rej)=>{
		pass = SaltyRNG.id(pass);
		email = SaltyRNG.id(email);
		const p = {res,rej,id:SaltyRNG.Id()};
		l.pending.push( p );
		ws.send(JSON.stringify( {op:"create",id:p.id,account:user,password:pass
            		,user:display,email:email, cred,jwt
        		,clientId:localStorage.getItem("sack/udb/clientId")
                        ,deviceId:localStorage.getItem("sack/udb/deviceId") }));
	} ).then( ( arg )=>{
		console.log( "login result is?", arg );
		connector.on( "create", arg )
	}).catch ((reason)=>{
		if( reason === "Account exists...") {
			return ws.doLogin( user, pass, cred, jwt );
		}
	});
}
ws.doGuest = function (user,cred,jwt) {
	//ws.send(
	return new Promise( (res,rej)=>{
		const p = {res,rej,id:SaltyRNG.Id()};
		l.pending.push( p );
		ws.send(`{op:guest,id:${JSON.stringify(p.id)},user:${JSON.stringify(user)}${jwt?(",jwt:"+JSON.stringify(jwt)):""}${cred?(",cred:"+JSON.stringify(cred)):""}${(cred&&jwt)?",google:true":""}
   	     		,clientId:${JSON.stringify(localStorage.getItem("sack/udb/clientId"))}
	                        ,deviceId:${JSON.stringify(localStorage.getItem("sack/udb/deviceId"))} }`);
	} ).then( ( arg )=>{
		//console.log( "login result is?", arg );
		connector.on( "guest", arg )
	});
}

// the sign-ins this server offers: [{id,label}]
// forget the automatic sign-in here and on the server
// The address each provider signed this browser in with last: { <provider id>:<address> }.
// Sent with the next sign-in so the provider goes straight to that account instead of asking
// which; forgotten on logout, so the next sign-in after that asks again.
function providerHints() {
	try { return JSON.parse( localStorage.getItem( "sack/udb/hints" ) ) || {}; } catch( err ) { return {}; }
}

ws.logout = function () {
	localStorage.removeItem( "sack/udb/resume" );
	localStorage.removeItem( "sack/udb/hints" );
	ws.send( "{op:logout}" );
}

ws.providers = function () {
	return new Promise( (res,rej)=>{
		const p = {res,rej,id:SaltyRNG.Id()};
		l.pending.push( p );
		ws.send( JSON.stringify( { op:"providers", id:p.id } ) );
	} );
}

// Sign in through a provider.  Call it straight from the click: the popup has to open
// in the same turn or the browser blocks it.  No provider script runs in this page;
// the popup comes back to the login server, which hands this page a one-time code.
ws.doProvider = function ( provider ) {
	const popup = window.open( "about:blank", "udbSignIn", "popup,width=520,height=700" );
	if( !popup ) return Promise.reject( new Error( "Please allow pop-ups for this page to sign in that way." ) );
	return new Promise( (res,rej)=>{
		const p = {res,rej,id:SaltyRNG.Id(),popup,done:null,provider};
		l.pending.push( p );
		ws.send( JSON.stringify( { op:"providerStart", id:p.id, provider, hint:providerHints()[provider] } ) );
	} ).then( ( arg )=>{
		connector.on( "login", arg )
	} );
}

// wait for the popup to hand back its code; resolves with it
function providerResult( popup, msg ) {
	return new Promise( (res,rej)=>{
		const finish = ( err, code )=>{
			window.removeEventListener( "message", heard );
			clearInterval( watch );
			try { popup.close(); } catch( e ) {}
			if( err ) rej( err ); else res( code );
		};
		const heard = ( evt )=>{
			const d = evt.data;
			if( evt.origin !== msg.origin || !d || d.op !== "udb-provider" || d.state !== msg.state ) return;
			if( d.code ) finish( null, d.code ); else finish( d.error || "Sign-in was not completed." );
		};
		window.addEventListener( "message", heard );
		// closed without an answer; a moment's grace so an answer in flight still lands
		const watch = setInterval( ()=>{ if( popup.closed ) setTimeout( ()=>finish( "" ), 800 ); }, 500 );
		popup.location = msg.url;
	} );
}

ws.getService = function (domain, service) {
	//ws.send(
	return new Promise( (res,rej)=>{
		pass = SaltyRNG.id(pass);
		const p = {res,rej,id:SaltyRNG.Id()};
		l.pending.push( p );
		ws.send(`{op:"service",id:${JSON.stringify(p.id)},domain:${JSON.stringify(domain)},service:${JSON.stringify(service)}}`);
	} );
}


const sesKey = localStorage.getItem("seskey");
if (sesKey) {
	// auto reconnect
	ws.send(`{op:"Login",seskey:${JSON.stringify(sesKey)}
        		,clientId:${JSON.stringify(localStorage.getItem("sack/udb/clientId"))}
                        ,deviceId:${JSON.stringify(localStorage.getItem("sack/udb/deviceId"))} }`);

}

ws.request = function (domain, service) {
	// like getService?  
	const p = { op: "request", id: SaltyRNG.Id(), p: null, domain: domain, service: service, res: null, rej: null };
	ws.send(`{op:"request",id:${JSON.stringify(p.id)},domain:${JSON.stringify(domain)},service:${JSON.stringify(service)}}`);
	p.p = new Promise((res, rej) => {
		p.res = res; p.rej = rej;
	}).then((msg) => {
		//console.log(" Service should have addr...", msg);
		const idx = l.pending.findIndex(pend => pend === p);
		if (idx >= 0) l.pending.splice(idx, 1);
		else console.log("Failed to find pending request.");
		return msg;
	})
	l.pending.push(p);
	return p.p;
}

ws.processMessage = function (ws, msg) {
	//console.log("socket gets a turn?", msg);
	if( msg.op === "resume"){
		let pend = null;
		for( let p = 0; p < l.pending.length; p++ ) {
			pend = l.pending[p];
			if( l.pending[p].id === msg.id ) {
				l.pending.splice(p,1);
				break;
			}
		}
		if( !pend ) {
			console.log( "Failed to find pending for :", msg );
			return;
		}
		if (msg.success) {
			pend.res(msg.name);
		} else 
			pend.rej();
		return true;
	} else if (msg.op === "login") {
		//console.log( "login message received:", msg );
		let pend = null;
		for( let p = 0; p < l.pending.length; p++ ) {
			pend = l.pending[p];
			if( l.pending[p].id === msg.id ) {
				l.pending.splice(p,1);
				break;
			}
		}
		if( !pend ) {
			console.log( "Failed to find pending for :", msg );
			return;
		}
		if (msg.success) {
			// what this resolves with reaches the page's login callback, and pages take a
			// false value as "login failed" (requestService.js), so never resolve empty;
			// same as resume does.
			pend.res( msg.name || true );
		} else if (msg.ban) {
			pend.rej( "Bannable Offense");
			Alert("Bannable Offense");
			localStorage.removeItem("sack/udb/clientId"); // reset this
			ws.close(1000, "Client respecting ban, and resetting");
		} else if (msg.device) {
			//temporary failure, this device was unidentified, or someone elses
			ws.send(JSON.stringify({ op: "device", deviceId: SaltyRNG.Id() }));
		} else {
			pend.rej( "Login Failed");
			Alert("Login Failed...");
		}
		return true;
	} else if (msg.op === "create") {
		let pend = null;
		for( let p = 0; p < l.pending.length; p++ ) {
			pend = l.pending[p];
			if( pend.id === msg.id ) {
				l.pending.splice(p,1);
				break;
			}
		}
		if (msg.success) {
			//Alert(" Login Success" );
			pend.res( true ); // see login: an empty result reads as a failure
			if( msg.deviceId ) localStorage.setItem("sack/udb/deviceId", msg.deviceId);
		} else if (msg.ban) {
			pend.rej( "Bannable Offense" );
			//Alert("Bannable Offense");
			localStorage.removeItem("sack/udb/clientId"); // reset this
			ws.close(1000, "Create count respecting ban, resetting");
		} else if (msg.device) {
			//temporary failure, this device was unidentified, or someone elses
			const newId = SaltyRNG.Id();
			localStorage.setItem("sack/udb/deviceId", newId);
			ws.send(JSON.stringify({ op: "device", deviceId: newId }));
			return true;
		} else if (msg.account) {
			pend.rej( "Account exists..." );
			Alert("Account Exists...");
		} else {
			pend.rej( "Login Failed" );
			Alert("Login Failed...");
		}
		return true;

	} else if (msg.op === "providers") {
		const i = l.pending.findIndex( ( p )=>p.id === msg.id );
		if( i >= 0 ) l.pending.splice( i, 1 )[0].res( msg.list || [] );
		return true;
	} else if (msg.op === "providerStart") {
		const i = l.pending.findIndex( ( p )=>p.id === msg.id );
		if( i < 0 ) return true;
		const pend = l.pending[i];
		const fail = ( why )=>{
			const j = l.pending.indexOf( pend ); if( j >= 0 ) l.pending.splice( j, 1 );
			if( why ) Alert( why ); // an empty reason: the person closed the window
			pend.rej( why );
		};
		if( !msg.ok ) { try { pend.popup.close(); } catch( e ) {} fail( msg.message || "That sign-in is not available." ); return true; }
		providerResult( pend.popup, msg ).then( ( code )=>{
			ws.send( JSON.stringify( { op:"providerFinish", id:pend.id, code } ) );
		}, fail );
		return true;
	} else if (msg.op === "provider") {
		const i = l.pending.findIndex( ( p )=>p.id === msg.id );
		if( i < 0 ) return true;
		const pend = l.pending.splice( i, 1 )[0];
		if( msg.success ) {
			if( msg.hint && pend.provider ) {
				const hints = providerHints();
				hints[pend.provider] = msg.hint;
				localStorage.setItem( "sack/udb/hints", JSON.stringify( hints ) );
			}
			pend.res( msg.name || true );
		}
		else { Alert( msg.message || "Login Failed..." ); pend.rej( msg.message || "Login Failed" ); }
		return true;
	} else if (msg.op === "set") {
		localStorage.setItem( "sack/udb/"+ msg.value, msg.key);
		return true; // client doesn't care.
	} else if (msg.op === "guest") {
		let pend = null;
		for( let p = 0; p < l.pending.length; p++ ) {
			pend = l.pending[p];
			if( pend.id === msg.id ) {
				l.pending.splice(p,1);
				break;
			}
		}
		if( !pend ) {
			console.log( "Failed to find pending for :", msg );
			return true;
		}
		if (msg.success) {
			pend.res( msg.name ); // resolves doGuest(), which raises connector "guest"
		} else {
			pend.rej( msg.name ? "Bad display name" : "Login Failed" );
			Alert( msg.name ? "That display name can't be used..." : "Login Failed..." );
		}
		return true;
	} else if (msg.op === "expect") {
		ws.on( "expect", msg );
		return true;
	} else if (msg.op === "device") {
		console.log( "Device specified is inactive - too many devices?" );
		ws.on( "deviceInactive", msg );
		return true;
	} else if (msg.op === "pickSash") {
		// handled by the login client (webSocketClient.js pickSash); let it through
		return false;
	} else if (msg.op === "request") {
		// reply from server
		for (let pend of l.pending) {
			if (pend.id === msg.id) {
				if (msg.ok) {
					//console.log("Got resolved service:", msg, msg.svc);
					pend.res({ svc: msg.svc, name: msg.name }); // return my user name also... (account login doesn't know)
				} else {
					if (msg.probe) Alert("Probe for services detected");
					else if (msg.noUsers) Alert("Service is not available to guests");
					// settle the request so the caller can put its form back up
					pend.rej(msg);
				}
			}
		}
		return true;
	} else {
		console.log( "Server sent unhandled message:", msg );
	}

}
