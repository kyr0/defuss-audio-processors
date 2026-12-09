var o=(e)=>440*2**((e-69)/12),u=(e)=>69+12*Math.log2(e/440),n=(e)=>20*Math.log10(Math.max(0.000001,Math.abs(e))),C=(e)=>10**(e/20),y=(e)=>0.5+15.5*e**3,Y=(e)=>Math.cbrt(Math.max(0,e-0.5)/15.5),V=(e)=>-3+27*e,D=(e)=>Math.min(1,Math.max(0,(e+3)/27));
export{o,u,n,C,y,Y,V,D};
