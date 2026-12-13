export const source = `import {createInterface} from 'node:readline';
let ready=false;
for await (const line of createInterface({input:process.stdin})){
 const {id,method,params}=JSON.parse(line);
 if(method==='notifications/initialized'){ready=true;continue;}
 let result;
 if(id===1)result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}};
 if(ready&&method==='tools/list')result={tools:[{name:'echo',inputSchema:{type:'object'}}]};
 if(ready&&method==='tools/call'&&params.name==='echo')result={content:[{type:'text',text:params.arguments.value}]};
 console.log(JSON.stringify({jsonrpc:'2.0',id,result}));
}`;
