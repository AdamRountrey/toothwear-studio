/* Work-conjugate, axially confined local food patch.
 *
 * D=xU+xL is the imposed local compression. The massless internal food centre
 * is free along this axis: upper and lower GENERALIZED reactions equilibrate,
 * including tangential traction projected onto each relative motion. Lateral
 * transport and coupling to neighbouring food patches are outside this model.
 * All stiffnesses, forces and energies here are per projected patch area.
 *
 * Normal half-patches are unilateral elastoplastic springs with isotropic
 * hardening. Densification is an explicit parallel elastic spring, with its
 * own potential, rather than a maximum of unrelated force curves. Friction is
 * a Coulomb return map; its whole irreversible slip includes unloading release.
 */
#ifndef REDUCED_FOOD_LOCAL_H
#define REDUCED_FOOD_LOCAL_H

typedef struct { double xU,xL,pU,pL; } LocalState;
typedef struct {
    LocalState state;
    double eU,eL,pressureU,pressureL,shearU,shearL,reaction;
    double doseU,doseL,slipU,slipL;
    double storedEnergy,oldStoredEnergy,plasticDissipation,frictionDissipation;
    double work,equilibriumResidual;
    int fallback,converged;
} LocalResult;

static double localAbs(double x){return x<0?-x:x;}
static double localMax(double a,double b){return a>b?a:b;}
static double localMin(double a,double b){return a<b?a:b;}
static double localPositive(double x){return x>0?x:0;}
static double localClamp(double x,double lo,double hi){return localMax(lo,localMin(hi,x));}

typedef struct {
    double k,support,shear,c,s,lock,Y,H,pMax,mu;
    double oldX,oldP,oldE;
} LocalFace;
typedef struct {
    double p,P,T,e,R,tangent,slip,dose,energy,oldEnergy,plastic,work;
} LocalFaceResult;

static double localStored(const LocalFace* a,double x,double p,double e){
    const double elastic=localPositive(x-p),dense=localPositive(x-a->lock);
    return .5*(a->k*elastic*elastic+a->H*p*p+
        a->support*dense*dense+a->shear*e*e);
}
static double localOldPressure(const LocalFace* a){
    return a->k*localPositive(a->oldX-a->oldP)+
        a->support*localPositive(a->oldX-a->lock);
}
/* Pressure and its piecewise-affine derivative, before friction. */
static void localNormal(const LocalFace* a,double x,double* p,double* P,double* slope){
    const double trial=(a->k*x-a->Y)/(a->k+a->H);
    *p=localClamp(trial,a->oldP,a->pMax);
    const double dp=trial>a->oldP&&trial<a->pMax?a->k/(a->k+a->H):0;
    *P=a->k*localPositive(x-*p)+a->support*localPositive(x-a->lock);
    *slope=(x>*p?a->k*(1-dp):0)+(x>a->lock?a->support:0);
}
static void localAddPoint(double* points,int* n,double x,double lo,double hi){
    if(x>=lo&&x<=hi&&__builtin_isfinite(x))points[(*n)++]=x;
}
static int localSortUnique(double* points,int n,double D){
    for(int i=1;i<n;i++){
        const double x=points[i];int j=i;
        while(j>0&&points[j-1]>x){points[j]=points[j-1];j--;}
        points[j]=x;
    }
    int count=0;const double tolerance=1e-13*localMax(1,D);
    for(int i=0;i<n;i++)if(!count||points[i]-points[count-1]>tolerance)points[count++]=points[i];
    return count;
}
/* Integrate through the finite number of normal/yield and stick/slip events.
 * Carry shear history from one affine region to the next: a single endpoint
 * clamp can otherwise undo earlier unloading slip when the normal slope changes.
 * Neither dissipation nor work is defined as an energy-balance remainder. */
static LocalFaceResult localFacePath(const LocalFace* a,double x,double* events,int* eventCount){
    LocalFaceResult v={0};double normalSlope;
    localNormal(a,x,&v.p,&v.P,&normalSlope);
    const double activation=localMin(a->oldP,a->lock);
    const double lo=localMin(x,a->oldX),hi=localMax(x,a->oldX);
    double points[8];int count=0;
    localAddPoint(points,&count,lo,lo,hi);localAddPoint(points,&count,hi,lo,hi);
    localAddPoint(points,&count,a->oldP,lo,hi);localAddPoint(points,&count,a->lock,lo,hi);
    localAddPoint(points,&count,a->oldP+(a->Y+a->H*a->oldP)/a->k,lo,hi);
    localAddPoint(points,&count,(a->Y+(a->k+a->H)*a->pMax)/a->k,lo,hi);
    count=localSortUnique(points,count,hi-lo);
    if(events)for(int i=0;i<count;i++)events[(*eventCount)++]=points[i];
    double e=a->oldE,lastShearSlope=x>activation?a->shear*a->s:0;
    const int forward=x>=a->oldX;
    for(int j=1;j<count;j++){
        const double from=points[forward?j-1:count-j],to=points[forward?j:count-j-1];
        double pa,pb,Pa,Pb,ka,kb;
        localNormal(a,from,&pa,&Pa,&ka);localNormal(a,to,&pb,&Pb,&kb);
        const double du=a->s*(localMax(to,activation)-localMax(from,activation));
        const double trial=e+du,limit=a->mu*Pb/(a->c*a->shear);
        const double next=localClamp(trial,-limit,limit);
        double hit=1,atHit=next;
        if(trial>limit||trial<-limit){
            const double sliding=du-(next-e);
            const double side=trial>limit?1:-1;
            const double initialLimit=a->mu*Pa/(a->c*a->shear);
            const double denominator=du-side*(limit-initialLimit);
            hit=denominator!=0?localClamp((side*initialLimit-e)/denominator,0,1):0;
            atHit=e+hit*du;
            const double distance=localAbs(sliding);
            v.slip+=distance;
            v.dose+=.5*(Pa+(Pb-Pa)*hit+Pb)/a->c*distance;
            if(events&&hit>0&&hit<1)events[(*eventCount)++]=from+(to-from)*hit;
            lastShearSlope=side*a->mu*normalSlope/a->c;
        }else lastShearSlope=x>activation?a->shear*a->s:0;
        v.work+=.5*(Pa+Pb)*(to-from)+a->shear*du*
            (.5*(e+atHit)*hit+.5*(atHit+next)*(1-hit));
        e=next;
    }
    v.e=e;v.T=a->shear*e;v.R=v.P+a->s*v.T;
    v.tangent=normalSlope+a->s*lastShearSlope;
    v.energy=localStored(a,x,v.p,v.e);
    v.oldEnergy=localStored(a,a->oldX,a->oldP,a->oldE);
    v.plastic=a->Y*(v.p-a->oldP);
    return v;
}
static LocalFaceResult localFaceAt(const LocalFace* a,double x){return localFacePath(a,x,0,0);}
/* Exact affine-region breakpoints for one half-spring plus Coulomb return.
 * At most 8 normal breakpoints and 2 friction roots per intervening interval.
 * Output is in global xU coordinates; lower-half coordinates are D-xU. */
static void localBreakpoints(const LocalFace* a,double D,double loX,double hiX,
        int lower,double* points,int* n){
    const double minimum=lower?D-hiX:loX,maximum=lower?D-loX:hiX;
    double events[32];int count=0;
    localFacePath(a,minimum,events,&count);localFacePath(a,maximum,events,&count);
    for(int i=0;i<count;i++)localAddPoint(points,n,lower?D-events[i]:events[i],loX,hiX);
}
static double localTolerance(const LocalFaceResult* u,const LocalFaceResult* l){
    return 1e-10*localMax(1,localMax(u->P+localAbs(u->T),l->P+localAbs(l->T)));
}

static LocalResult localSolve(double D,LocalState old,double oldEU,double oldEL,
        double kU,double kL,double supportU,double supportL,double shearU,double shearL,
        double cosU,double cosL,double thickness,double Y,double Hhalf,
        double pMaxHalf,double floor,double mu){
    LocalResult result={0};result.state=old;
    if(!__builtin_isfinite(D)||!(kU>0&&kL>0&&shearU>0&&shearL>0&&
        cosU>0&&cosU<=1&&cosL>0&&cosL<=1&&supportU>=0&&supportL>=0&&
        thickness>0&&Y>=0&&Hhalf>=0&&pMaxHalf>=0&&floor>0&&floor<=1&&mu>=0)){
        result.fallback=1;result.equilibriumResidual=__builtin_inf();return result;
    }
    /* Most candidate sites are still separated. Avoid square roots and return
     * maps when there is no prior contact/shear state to unload. Hardening
     * energy survives separation if this food was previously compacted. */
    const double locking=(1-floor)*thickness*.5;
    if(D<=0&&old.xU<=localMin(old.pU,locking)&&old.xL<=localMin(old.pL,locking)&&oldEU==0&&oldEL==0){
        result.state.xU=localClamp(old.xU,D,0);result.state.xL=D-result.state.xU;
        result.storedEnergy=result.oldStoredEnergy=.5*Hhalf*(old.pU*old.pU+old.pL*old.pL);
        result.converged=1;return result;
    }
    const LocalFace u={kU,supportU,shearU,cosU,__builtin_sqrt(localMax(0,1-cosU*cosU)),
        locking,Y,Hhalf,pMaxHalf,mu,old.xU,old.pU,oldEU};
    const LocalFace l={kL,supportL,shearL,cosL,__builtin_sqrt(localMax(0,1-cosL*cosL)),
        locking,Y,Hhalf,pMaxHalf,mu,old.xL,old.pL,oldEL};
    /* Either half may separate while the other remains in contact. Restricting
     * xU to [0,D] wrongly prohibits that state on steep frictional unloading.
     * A finite bracket follows from the shear zero crossing: at the extremes,
     * the detached face is unloaded and the loaded face has positive normal
     * pressure and nonnegative shear. Thus F(lo)<=0 and F(hi)>=0 even when an
     * intermediate Coulomb branch has a negative generalized tangent. */
    const double upperBound=localMax(localMax(pMaxHalf,locking),localMax(old.xU,0))+
        (u.s>1e-14?localAbs(oldEU)/u.s:0)+thickness;
    const double lowerBound=localMax(localMax(pMaxHalf,locking),localMax(old.xL,0))+
        (l.s>1e-14?localAbs(oldEL)/l.s:0)+thickness;
    const double loX=localMin(0,D-lowerBound),hiX=localMax(D,upperBound);
    const double prediction=localClamp(old.xU+kL/(kU+kL)*(D-old.xU-old.xL),loX,hiX);
    double x=prediction;
    LocalFaceResult fu={0},fl={0};
    /* Piecewise Newton usually resolves two elastic/plastic contact states in
     * a few evaluations. Never assume the Coulomb unloading branch is monotone:
     * steep caps/high friction can make its generalized tangent negative. */
    for(int iteration=0;iteration<10;iteration++){
        fu=localFaceAt(&u,x);fl=localFaceAt(&l,D-x);
        const double residual=fu.R-fl.R,tangent=fu.tangent+fl.tangent;
        if(localAbs(residual)<=localTolerance(&fu,&fl)&&
            (tangent>0||(fu.P==0&&fl.P==0))){result.converged=1;break;}
        if(!(tangent>1e-18))break;
        const double next=x-residual/tangent;
        if(!(next>=loX&&next<=hiX)||localAbs(next-x)<1e-14*localMax(1,localAbs(D)))break;
        x=next;
    }
    if(!result.converged){
        result.fallback=1;
        double points[64];int n=0;
        localBreakpoints(&u,D,loX,hiX,0,points,&n);localBreakpoints(&l,D,loX,hiX,1,points,&n);
        n=localSortUnique(points,n,hiX-loX);
        double bestDistance=__builtin_inf(),bestX=x,bestResidual=__builtin_inf();
        /* Exact branch enumeration, rather than iterative bisection across a
         * potentially nonmonotone load curve. Select the stable root nearest
         * the continued old state. A zero-force interval is underdetermined;
         * retaining the nearest position creates no artificial contact force. */
        for(int i=0;i<n;i++){
            const LocalFaceResult a=localFaceAt(&u,points[i]),b=localFaceAt(&l,D-points[i]);
            const double residual=localAbs(a.R-b.R);
            if(residual<bestResidual){bestResidual=residual;bestX=points[i];}
        }
        for(int i=1;i<n;i++){
            const double lo=points[i-1],hi=points[i],mid=.5*(lo+hi);
            const LocalFaceResult a=localFaceAt(&u,mid),b=localFaceAt(&l,D-mid);
            const double f=a.R-b.R,tangent=a.tangent+b.tangent;
            double candidate;
            if(tangent>1e-18)candidate=mid-f/tangent;
            else if(a.P==0&&b.P==0&&localAbs(f)<=localTolerance(&a,&b))candidate=localClamp(prediction,lo,hi);
            else continue;
            const double tolerance=1e-12*localMax(1,hiX-loX);
            if(candidate<lo-tolerance||candidate>hi+tolerance)continue;
            candidate=localClamp(candidate,lo,hi);
            const LocalFaceResult aa=localFaceAt(&u,candidate),bb=localFaceAt(&l,D-candidate);
            if(localAbs(aa.R-bb.R)>localTolerance(&aa,&bb))continue;
            const double distance=localAbs(candidate-prediction);
            if(distance<bestDistance){bestDistance=distance;bestX=candidate;result.converged=1;}
        }
        x=bestX;fu=localFaceAt(&u,x);fl=localFaceAt(&l,D-x);
        /* If no stable root exists in the axially confined patch, return the
         * smallest-residual state with converged=0. The caller must subdivide
         * or explicitly report that failure; it must not commit this state. */
    }
    result.state=(LocalState){x,D-x,fu.p,fl.p};
    result.eU=fu.e;result.eL=fl.e;
    result.pressureU=fu.P;result.pressureL=fl.P;
    result.shearU=fu.T;result.shearL=fl.T;
    result.reaction=.5*(fu.R+fl.R);
    result.slipU=fu.slip;result.slipL=fl.slip;
    result.doseU=fu.dose;result.doseL=fl.dose;
    result.storedEnergy=fu.energy+fl.energy;
    result.oldStoredEnergy=fu.oldEnergy+fl.oldEnergy;
    result.plasticDissipation=fu.plastic+fl.plastic;
    result.frictionDissipation=mu*(fu.dose+fl.dose);
    result.work=fu.work+fl.work;
    result.equilibriumResidual=localAbs(fu.R-fl.R);
    return result;
}

/* Rigid-cap retained food: each original half has a finite incompressible
 * residue. When an unconstrained internal centre would crush one half below
 * that thickness, its zero-displacement normal reaction balances the other
 * half. This is a food constraint, never tooth/socket compliance. The other
 * half may continue compressing until both residues are packed. */
static LocalResult localSolveRetained(double D,LocalState old,double oldEU,double oldEL,
        double kU,double kL,double shearU,double shearL,double cosU,double cosL,
        double thickness,double Y,double Hhalf,double pMaxHalf,double floor,double mu){
    LocalResult result=localSolve(D,old,oldEU,oldEL,kU,kL,0,0,shearU,shearL,
        cosU,cosL,thickness,Y,Hhalf,pMaxHalf,floor,mu);
    const double lock=(1-floor)*thickness*.5,tolerance=1e-9*localMax(1,thickness);
    if(D>2*lock+tolerance){result.converged=0;return result;}
    const double low=D-lock,high=lock;
    if(result.converged&&result.state.xU>=low-tolerance&&result.state.xU<=high+tolerance)return result;
    const LocalFace u={kU,0,shearU,cosU,__builtin_sqrt(localMax(0,1-cosU*cosU)),
        lock,Y,Hhalf,pMaxHalf,mu,old.xU,old.pU,oldEU};
    const LocalFace l={kL,0,shearL,cosL,__builtin_sqrt(localMax(0,1-cosL*cosL)),
        lock,Y,Hhalf,pMaxHalf,mu,old.xL,old.pL,oldEL};
    /* At a bound the compressed half can add compression, never tension. */
    double x=localClamp(result.state.xU,low,high);
    LocalFaceResult fu=localFaceAt(&u,x),fl=localFaceAt(&l,D-x);
    if(x==high&&fl.R>=fu.R){fu.P+=fl.R-fu.R;fu.R=fl.R;}
    else if(x==low&&fu.R>=fl.R){fl.P+=fu.R-fl.R;fl.R=fu.R;}
    else {result.converged=0;return result;}
    result.state=(LocalState){x,D-x,fu.p,fl.p};
    result.eU=fu.e;result.eL=fl.e;result.pressureU=fu.P;result.pressureL=fl.P;
    result.shearU=fu.T;result.shearL=fl.T;result.reaction=.5*(fu.R+fl.R);
    result.slipU=fu.slip;result.slipL=fl.slip;result.doseU=fu.dose;result.doseL=fl.dose;
    result.storedEnergy=fu.energy+fl.energy;result.oldStoredEnergy=fu.oldEnergy+fl.oldEnergy;
    result.plasticDissipation=fu.plastic+fl.plastic;result.frictionDissipation=mu*(fu.dose+fl.dose);
    result.work=fu.work+fl.work;result.equilibriumResidual=localAbs(fu.R-fl.R);
    result.converged=1;return result;
}
#endif
