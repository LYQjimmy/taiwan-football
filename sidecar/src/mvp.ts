// No HTTP handler and no provider credentials. Only a private Service Binding.
type ScheduleEnv = {
  MVP_STAGE?:string; REL_NEWS_SYNC?:string; REL_NEWS_UNTIL?:string; REL_NEWS_TOKEN?:string;
  NEWS_SITE?:{fetch:(req:Request)=>Promise<Response>};
};

export default {
  async scheduled(controller:{scheduledTime:number},env:ScheduleEnv) {
    const end=Date.parse(env.REL_NEWS_UNTIL ?? "");
    const slot=controller.scheduledTime;
    if (env.MVP_STAGE!=="production" || env.REL_NEWS_SYNC!=="433" || !env.NEWS_SITE ||
        !env.REL_NEWS_TOKEN || !/^[a-zA-Z0-9_-]{32,128}$/.test(env.REL_NEWS_TOKEN) ||
        !(end>Date.now()) || new Date(end).toISOString()!==env.REL_NEWS_UNTIL ||
        slot!==Math.floor(Date.now()/3600000)*3600000) return;
    const result=await env.NEWS_SITE.fetch(new Request("https://news-internal.invalid/api/internal/news-433",{
      method:"POST",redirect:"manual",headers:{
        authorization:"Bearer "+env.REL_NEWS_TOKEN,"x-news-slot":String(slot),
      },
    }));
    if (!result.ok && result.status!==409) throw Error("news_cycle_denied");
  },
};
