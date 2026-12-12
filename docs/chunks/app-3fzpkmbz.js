var s=(e)=>440*2**((e-69)/12),v=(e)=>69+12*Math.log2(e/440),d=(e)=>20*Math.log10(Math.max(0.000001,Math.abs(e))),F=(e)=>10**(e/20),E=(e)=>0.5+15.5*e**3,Wt=(e)=>Math.cbrt(Math.max(0,e-0.5)/15.5),Q=(e)=>-3+27*e,gt=(e)=>Math.min(1,Math.max(0,(e+3)/27));
export{s,v,d,F,E,Wt,Q,gt};
