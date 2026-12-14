
export const config = (await 
		import( ((process.platform=="win32")?"file://":"")+process.cwd()+"/config-login-service.jsox" ).catch(err=>{ 
			return import( ((process.platform=="win32")?"file://":"")+process.cwd()+"/config.jsox" ).catch(err=>{ 
				return {default:{dsn:"maria-udb"}
						, certPath:"."
						, allowGuestServices: false
				}
		})
})).default;

// Where browsers reach this login server: `publicUrls` (a list, for more than one public
// node) or the single `publicUrl`; `publicAddresses` / `publicAddress` are read the same way.
// An entry with no scheme ("host:port") gets this server's own.  null when none is set.
export function publicUrls() {
	const scheme = config.certPath ? "https://" : "http://";
	const list = [].concat( config.publicUrls || [], config.publicUrl || [], config.publicAddresses || [], config.publicAddress || [] )
		.filter( ( u )=>"string" === typeof u && u )
		.map( ( u )=>( u.includes( "://" ) ? u : scheme + u ).replace( /[/]+$/, "" ) )
		.filter( ( u, i, a )=>a.indexOf( u ) === i );
	return list.length ? list : null;
}

// What a service is told when it is registered; publicUrls is left out when none are configured.
export function registerReply( sid ) {
	const reply = { op:"register", ok:true, sid };
	const urls = publicUrls();
	if( urls ) reply.publicUrls = urls;
	return reply;
}
