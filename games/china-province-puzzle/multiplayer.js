(function(){
"use strict";
function query(name){
    var parts=location.search.replace(/^\?/,"").split("&"),i,p;
    for(i=0;i<parts.length;i++){p=parts[i].split("=");if(decodeURIComponent(p[0]||"")===name)return decodeURIComponent((p[1]||"").replace(/\+/g," "));}
    return "";
}
var room=query("room"),token=query("token"),role=query("role"),api="/api/rooms/";
if(!room||!token||role!=="player")return;
window.PROVINCE_MULTIPLAYER=true;
window.PROVINCE_MATCH_ENDED=false;
var started=false,restored=false,lastPosted="",pollId=null;
var banner=document.createElement("div");
banner.id="multiplayerBanner";
banner.style.cssText="position:fixed;z-index:2000;top:8px;left:50%;transform:translateX(-50%);background:#203c32;color:#fff;padding:10px 18px;border-radius:12px;box-shadow:0 5px 20px #0002;font:700 14px system-ui;max-width:calc(100% - 20px);text-align:center";
banner.textContent="Connected to room "+room+" · Waiting for host";
document.body.appendChild(banner);
function request(url,method,data){
    return fetch(url,{method:method||"GET",headers:data?{"Content-Type":"application/json"}:{},body:data?JSON.stringify(data):undefined,cache:"no-store"})
        .then(function(response){return response.json().then(function(body){if(!response.ok)throw new Error(body.error||"Connection error.");return body;});});
}
function timeText(seconds){
    if(seconds===null||seconds===undefined)return "--:--";
    var m=Math.floor(seconds/60),s=seconds%60;
    return (m<10?"0":"")+m+":"+(s<10?"0":"")+s;
}
function showResults(state){
    window.PROVINCE_MATCH_ENDED=true;
    if(pollId)clearInterval(pollId);
    var rows="";
    state.players.forEach(function(player){
        rows+="<tr><td>"+player.rank+"</td><td>"+escapeHtml(player.name)+"</td><td>"+player.placed+" / 34</td><td>"+(player.finish_time||"—")+"</td></tr>";
    });
    document.body.innerHTML='<main style="min-height:100vh;display:grid;place-items:center;background:#f3f5f1;padding:20px;font-family:system-ui"><section style="background:white;padding:28px;border-radius:22px;width:min(720px,100%);box-shadow:0 12px 36px #233e3310"><div style="color:#28745c;font-weight:800">ROOM '+room+'</div><h1 style="color:#1c4035">Match finished</h1><p>'+(state.end_reason==="time_limit"?"The time limit expired.":"Every player finished the puzzle.")+'</p><table style="width:100%;border-collapse:collapse;text-align:left"><thead><tr><th style="padding:10px">Rank</th><th>Player</th><th>Placed</th><th>Finished in</th></tr></thead><tbody>'+rows+'</tbody></table><p><a href="multiplayer.html">Back to multiplayer lobby</a></p></section></main>';
}
function escapeHtml(value){
    return String(value).replace(/[&<>"']/g,function(ch){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[ch];});
}
function poll(){
    request(api+room+"?role=player&token="+encodeURIComponent(token)).then(function(state){
        if(state.status==="waiting"){
            banner.textContent="Room "+room+" · Waiting for host to start · "+state.player_count+" players";
            var soloStart=document.getElementById("startBtn");
            if(soloStart)soloStart.style.display="none";
            return;
        }
        if(state.status==="running"){
            banner.textContent="Room "+room+" · "+timeText(state.remaining_seconds)+" remaining · "+state.finished_count+"/"+state.player_count+" finished";
            if(!started&&window.PROVINCE_GAME_READY&&typeof window.startProvinceGame==="function"){
                window.startProvinceGame();
                started=true;
                if(!restored&&state.your_placed_names&&state.your_placed_names.length&&typeof window.restoreProvinceGame==="function"){
                    window.restoreProvinceGame(state.your_placed_names);
                }
                restored=true;
                var restart=document.getElementById("restartBtn");
                if(restart)restart.style.display="none";
                var exit=document.getElementById("exitBtn");
                if(exit)exit.style.display="none";
            }
            if(state.remaining_seconds===0){
                window.PROVINCE_MATCH_ENDED=true;
            }
            return;
        }
        showResults(state);
    }).catch(function(error){
        banner.textContent="Room "+room+" · "+error.message;
    });
}
window.addEventListener("province-progress",function(event){
    if(!started||window.PROVINCE_MATCH_ENDED)return;
    var names=event.detail.placedNames||[];
    var key=names.slice().sort().join("|");
    if(key===lastPosted)return;
    lastPosted=key;
    request(api+room+"/progress","POST",{player_token:token,placed_names:names}).then(function(state){
        if(state.status==="finished")showResults(state);
    }).catch(function(error){banner.textContent="Room "+room+" · "+error.message;});
});
poll();
pollId=setInterval(poll,900);
})();