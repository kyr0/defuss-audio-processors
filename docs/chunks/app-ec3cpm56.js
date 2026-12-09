var o=(e)=>440*2**((e-69)/12),m=(e)=>69+12*Math.log2(e/440),p=(e)=>20*Math.log10(Math.max(0.000001,Math.abs(e))),b=(e)=>10**(e/20),y=(e)=>0.5+15.5*e**3,Y=(e)=>Math.cbrt(Math.max(0,e-0.5)/15.5),T=(e)=>-3+27*e,F=(e)=>Math.min(1,Math.max(0,(e+3)/27));
export{o,m,p,b,y,Y,T,F};
