(function(){
  "use strict";
  const video=document.getElementById("bgVideo");
  const toggle=document.getElementById("videoToggle");
  if(!video||!toggle)return;

  toggle.addEventListener("click",function(){
    if(video.paused){
      video.play().catch(function(){});
      toggle.textContent="暂停背景视频";
      toggle.setAttribute("aria-pressed","false");
    }else{
      video.pause();
      toggle.textContent="继续背景视频";
      toggle.setAttribute("aria-pressed","true");
    }
  });
})();
