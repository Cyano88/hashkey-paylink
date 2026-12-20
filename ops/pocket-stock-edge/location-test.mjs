const denied=new Set(['US','AS','GU','MP','PR','UM','VI','KP','IR','MM']);
const regions=new Intl.DisplayNames(['en'],{type:'region',fallback:'none'});
export default {
  async fetch(request) {
    const headers={'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'"};
    const url=new URL(request.url);
    const reply=(data,status=200)=>Response.json({testOnly:true,...data},{status,headers});
    if(request.method!=='GET')return reply({error:'GET only'},405);
    if(url.pathname!=='/')return reply({error:'Unknown path'},404);
    if(url.search||request.headers.has('authorization')||request.headers.has('cookie'))return reply({error:'Use a plain request'},400);
    const country=request.cf?.country;
    if(typeof country!=='string'||!/^[A-Z]{2}$/.test(country)||['XX','ZZ','EU','UN','EZ','XA','XB','QO'].includes(country)||!regions.of(country))return reply({location:'unknown'},503);
    return reply({country,location:denied.has(country)?'restricted':'pass'});
  }
};
