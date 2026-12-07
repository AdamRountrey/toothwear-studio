/* Independent, quasistatic compression columns and tension-only leaf strips.
 * Reference closure is an arc in mm. A site's local arc travel is metric times
 * closure. Pressure is in N/mm²; row force is normal to the individual cap. */
typedef struct {
    double gap, metric, thickness, area, radius, cu, cl, su, sl;
    double crushK, supportK, share, shearU, shearL, exitDistance, directIndex;
} Site;
typedef struct {
    double plastic, remaining, upperShear, lowerShear, upperDose, lowerDose;
    double oldUpper, oldLower;
} History;
typedef struct {
    double upper, lower, gap0, restHeight, span, section, cu, cl, su, sl;
    double area, halfThickness, radius, metric;
} Strip;
typedef struct {
    double maxExtension, upperShear, lowerShear, upperDose, lowerDose;
    double oldUpper, oldLower;
} StripHistory;
typedef struct { double site, gap, rate, normalRate, area, lever; } Direct;
typedef struct { double forceU,forceL, localMoment,stripMoment,frictionMoment,directMoment,directN;
    double broken,softened,outflow,lowerProjected,upperProjected,maxDamage,upperDose,lowerDose;
    double localStored,localPlastic,localFriction,localReleased,localWork,localGeometryWork;
    double localResidual,localFallbacks,localFailures;
    double bridgeStored,bridgeFracture,bridgeRelease,bridgeWork,bridgeCompliance;
    double routeLimits,routeErrors,compressedRoutes,fractureFailures,fractureEventFraction,foodPartitionLimits,effectivePeakMoment,effectiveSeparationRelease; } Totals;
/* Each along-row bridge owns one tributary leaf ribbon, not a copy at every
 * grid point. Portals are the actual exposed angular tooth caps. */
typedef struct { double a,b,path,count,gripA,countA,gripB,countB,section,thickness,z; } Bridge;
typedef struct { double lo,hi,reference,radius,metric,directIndex,site; } Portal;
typedef struct { double site,weight; } Grip;
typedef struct { double rest,pull,maxExtension,damage,tension,blocked,slipA,slipB;
    double ax,ay,bx,by; } BridgeHistory;
void* memcpy(void* dest,const void* source,unsigned long count){
    volatile unsigned char* d=dest;const volatile unsigned char* s=source;
    for(unsigned long i=0;i<count;i++)d[i]=s[i];
    return dest;
}

extern double expm1(double);
extern double log1p(double);
static double positive(double x) { return x>0?x:0; }
static double min(double a,double b) { return a<b?a:b; }
static double max(double a,double b) { return a>b?a:b; }
static double sign(double x){return x<0?-1:1;}
extern double sin(double);
extern double cos(double);
static double clamp(double x,double lo,double hi){return max(lo,min(hi,x));}
#include "reducedFoodLocal.h"
#include "effectiveFoodLocal.h"
int localResultDoubles(void){return (sizeof(LocalResult)+7)/8;}
/* Read-only normal constitutive query for the conservative transport operator.
 * The query follows carried permanent compression with the actual food
 * modulus, never the numerical tooth penalty. Tangential transport/friction
 * is integrated separately along the certified spatial path. */
void transportNormalProbe(double gap,double thickness,double area,double cu,double cl,
        const double* mat,const LocalState* old,double* out){
    const double k=2*mat[0]/thickness,shear=2*(mat[0]/2.6)/thickness;
    const LocalResult r=localSolve(thickness-gap,*old,0,0,k,k,0,0,shear,shear,
        cu,cl,thickness,mat[1],2*mat[2]/thickness,mat[3]*thickness/2,mat[4],0);
    out[0]=r.state.xU;out[1]=r.state.xL;out[2]=r.state.pU;out[3]=r.state.pL;
    out[4]=r.pressureU*area/cu;out[5]=r.pressureL*area/cl;
    out[6]=r.storedEnergy*area;out[7]=r.oldStoredEnergy*area;
    out[8]=r.plasticDissipation*area;out[9]=r.work*area;
    out[10]=r.equilibriumResidual*area;out[11]=r.converged;
}
#include "reducedFoodFracture.h"
int fractureStateDoubles(void){return sizeof(FractureState)/8;}
int fractureResultDoubles(void){return (sizeof(FractureResult)+7)/8;}
void fractureProbe(double extension,double length,double E,double strength,double Gc,
        const FractureState* old,FractureResult* result){
    *result=fractureAdvance(extension,length,E,strength,Gc,*old);
}
#include "reducedFoodRoute.h"
static void collectFracture(const FractureResult* r,FractureState old,double section,
        double strength,double Gc,Totals* t){
    if(!r->valid){t->fractureFailures++;return;}
    t->bridgeStored+=section*r->storedEnergy;
    t->bridgeFracture+=section*r->fractureDissipation;
    t->bridgeRelease+=section*r->releaseDissipation;
    t->bridgeWork+=section*r->extensionWork;
    t->bridgeCompliance+=section*r->complianceWork;
    // Resolve a new loading-envelope crossing before inspecting the post-tear
    // torque. Otherwise a coarse step can skip the force peak before rupture.
    const double wc=2*Gc/strength,peak=strength*(1-old.maxOpening/wc);
    const double threshold=r->state.compliance*peak+old.maxOpening;
    const double distance=threshold-old.extension,travel=r->state.extension-old.extension;
    if(r->fractureDissipation>0&&old.maxOpening<wc&&distance>1e-7&&travel>distance)
        t->fractureEventFraction=min(t->fractureEventFraction,distance/travel);
}
static double gripForce(const Grip* grips,int start,int count,const Site* sites,const History* history,
        const LocalResult* local){
    double force=0;
    for(int j=start;j<start+count;j++){
        const Grip g=grips[j];const Site* a=sites+(int)g.site;
        const LocalResult r=local[(int)g.site];
        force+=g.weight*a->area*history[(int)g.site].remaining*(r.pressureU/a->cu+r.pressureL/a->cl);
    }
    return force;
}
static void drawThrough(const Grip* grips,int start,int count,const Site* sites,History* history,
        const LocalResult* local,double distance,int commit,double* extraSlip,Totals* t){
    for(int j=start;j<start+count;j++){
        const Grip g=grips[j];const Site* a=sites+(int)g.site;History* h=history+(int)g.site;
        const LocalResult r=local[(int)g.site];
        const double weight=g.weight*a->area*h->remaining;
        const double wu=weight*r.pressureU/a->cu*distance,wl=weight*r.pressureL/a->cl*distance;
        t->upperDose+=wu;t->lowerDose+=wl;
        extraSlip[(int)g.site]+=2*g.weight*distance;
        if(commit){h->upperDose+=wu;h->lowerDose+=wl;}
    }
}
static void advanceBridges(int nb,const Bridge* bridges,BridgeHistory* histories,const Portal* portals,
        const Grip* grips,const Site* sites,History* history,const double* wear,const double* mat,
        const LocalResult* local,double q,int commit,double* damage,double* extraSlip,double* routes,
        FractureState* fractureStates,double* routeCounts,Totals* t){
    const double E=mat[5],strength=mat[6],fracture=mat[7],mu=mat[8];
    int routeOffset=0;
    for(int i=0;i<nb;i++){
        const Bridge b=bridges[i];BridgeHistory h=histories[i];
        const int capacityPoints=(int)b.count+1,offset=routeOffset;
        routeOffset+=3*capacityPoints;
        if(h.damage>=1){
            // A genuinely severed ribbon no longer imposes a connected route.
            // Its retained fragments remain in the local compression model.
            routeCounts[i]=0;t->broken++;t->maxDamage=1;
            for(int end=0;end<2;end++){
                const int first=end?(int)b.gripB:(int)b.gripA,n=end?(int)b.countB:(int)b.countA;
                for(int j=first;j<first+n;j++)damage[(int)grips[j].site]=min(1,damage[(int)grips[j].site]+grips[j].weight);
            }
            continue;
        }
        double xy[2*capacityPoints],velocity[2*capacityPoints];int contacts[capacityPoints];
        int compressed=0;
        const int count=routedBridgePath(&b,portals,wear,q,mat[11],mat[12],mat[13],mat[4],xy,velocity,contacts,&compressed);
        routeCounts[i]=count>0?count:0;
        if(count<=0){
            // No geometric event is material damage. The caller rolls back the
            // whole trial and locates the last representable pose before opening.
            if(count==-1)t->routeLimits++;else t->routeErrors++;
            continue;
        }
        h.blocked=0;t->compressedRoutes+=compressed>0;
        double length=0,derivative=0;
        for(int j=1;j<count;j++){
            const double dx=xy[2*j]-xy[2*j-2],dy=xy[2*j+1]-xy[2*j-1],L=__builtin_sqrt(dx*dx+dy*dy);
            length+=L;
            if(L>1e-12)derivative+=(dx*(velocity[2*j]-velocity[2*j-2])+dy*(velocity[2*j+1]-velocity[2*j-1]))/L;
        }
        h.ax=xy[0];h.ay=xy[1];h.bx=xy[2*count-2];h.by=xy[2*count-1];
        if(commit)for(int j=0;j<count;j++){routes[offset+3*j]=xy[2*j];routes[offset+3*j+1]=xy[2*j+1];routes[offset+3*j+2]=b.z;}
        if(h.rest<=0)h.rest=length;
        const double ga=gripForce(grips,(int)b.gripA,(int)b.countA,sites,history,local);
        const double gb=gripForce(grips,(int)b.gripB,(int)b.countB,sites,history,local);
        const double capacity=mu*min(ga,gb)/b.section,oldRest=h.rest+h.pull;
        const FractureState oldFracture=fractureStates[i];
        const double wc=2*fracture/strength,wm=oldFracture.maxOpening;
        const double tractionPeak=strength*(1-wm/wc);
        const double cohesiveCompliance=wm<wc?fractureSecant(wm,strength,wc):0;
        const double payout=wm<wc&&capacity<tractionPeak?
            positive((length-capacity*cohesiveCompliance)/(1+capacity/E)-oldRest):0;
        h.pull+=payout;
        const double rest=h.rest+h.pull,extension=positive(length-rest);
        const FractureResult fr=fractureAdvance(extension,rest,E,strength,fracture,oldFracture);
        collectFracture(&fr,oldFracture,b.section,strength,fracture,t);
        h.maxExtension=fr.state.maxOpening;h.damage=fr.damage;h.tension=fr.traction*b.section;
        if(h.damage>=1)routeCounts[i]=0;
        if(h.damage>=1)t->broken++;else if(h.damage>0)t->softened++;
        t->maxDamage=max(t->maxDamage,h.damage);
        for(int end=0;end<2;end++){
            const int first=end?(int)b.gripB:(int)b.gripA,n=end?(int)b.countB:(int)b.countA;
            for(int j=first;j<first+n;j++)damage[(int)grips[j].site]=min(1,damage[(int)grips[j].site]+h.damage*grips[j].weight);
        }
        double travelled=0;
        for(int j=0;j<count;j++){
            double fx=0,fy=0;
            if(j>0){const double dx=xy[2*j]-xy[2*j-2],dy=xy[2*j+1]-xy[2*j-1],L=__builtin_sqrt(dx*dx+dy*dy);travelled+=L;if(L>1e-12){fx-=dx/L;fy-=dy/L;}}
            if(j<count-1){const double dx=xy[2*j+2]-xy[2*j],dy=xy[2*j+3]-xy[2*j+1],L=__builtin_sqrt(dx*dx+dy*dy);if(L>1e-12){fx+=dx/L;fy+=dy/L;}}
            if(j>0&&j<count-1&&contacts[j]<0)continue;
            const int site=j==0?(int)b.a:j==count-1?(int)b.b:(int)portals[(int)b.path+contacts[j]/2].site;
            const Site a=sites[site];
            const double radial=__builtin_sqrt(xy[2*j]*xy[2*j]+xy[2*j+1]*xy[2*j+1]);
            const double projected=h.tension*(-xy[2*j+1]*fx+xy[2*j]*fy)/radial;
            const int upper=j==0||j==count-1?projected>=0:(contacts[j]%2)==0;
            const double force=positive(upper?projected:-projected)/(upper?a.cu:a.cl);
            if(upper){t->forceU+=force;t->upperProjected+=force*a.cu;}else{t->forceL+=force;t->lowerProjected+=force*a.cl;}
            if(j>0&&j<count-1&&payout>0){
                const double distance=payout*(ga<=gb?1-travelled/length:travelled/length),dose=force*distance;
                if(upper){t->upperDose+=dose;if(commit)history[site].upperDose+=dose;}
                else{t->lowerDose+=dose;if(commit)history[site].lowerDose+=dose;}
                extraSlip[site]+=distance;
            }
        }
        // Generalized force is T*dL/dq. Pull-through is driven by this same
        // tension; adding its friction work as a second torque would double it.
        t->stripMoment+=h.tension*derivative*mat[11];
        if(payout>0){
            if(ga<=gb){h.slipA+=payout;drawThrough(grips,(int)b.gripA,(int)b.countA,sites,history,local,payout,commit,extraSlip,t);}
            else{h.slipB+=payout;drawThrough(grips,(int)b.gripB,(int)b.countB,sites,history,local,payout,commit,extraSlip,t);}
        }
        if(commit){histories[i]=h;fractureStates[i]=fr.state;}
    }
}
static double slip(double du,double force,double oldForce,double mu,double shearK,
                   double oldShear,double* newShear,double* increment) {
    if (force<=0 || shearK<=0) { *newShear=0; *increment=0;return 0; }
    const double trial=oldShear+du;
    const double limit=mu*force/shearK;
    *newShear=sign(trial)*min(__builtin_fabs(trial),limit);
    // Decreasing normal load can relax stored shear. With this reduced model
    // only the slip driven by current relative motion contributes abrasion.
    const double sliding=min(__builtin_fabs(du),__builtin_fabs(trial-*newShear));
    *increment=.5*(force+oldForce)*sliding;
    return shearK*(*newShear);
}
static double direct_wear(double gap0,double rate,double prior,double from,double to,double exposed) {
    const double v=rate/.25*exposed;
    if(v<=1e-12) return prior;
    const double gap=gap0+prior,d0=positive(from-gap);
    const double dt=to>=from?positive(to-max(from,gap)):min(from-to,log1p(v*d0)/v);
    if(dt<=0)return prior;
    const double remain=-expm1(-v*dt)/v;
    return prior+positive(to>=from?dt-remain+d0*v*remain:(1+d0*v)*remain-dt);
}
static double stripHeight(const Strip* strip, const Site* sites, const double* wear, double closure) {
    const Site u=sites[(int)strip->upper],l=sites[(int)strip->lower];
    const double uw=u.directIndex<0?0:wear[(int)u.directIndex];
    const double lw=l.directIndex<0?0:wear[(int)l.directIndex];
    // Compression places each strip endpoint at the shared food centre,
    // preventing homogeneous flat-platen compaction from stretching the sheet.
    const double upperCompression=positive(u.thickness+u.metric*(closure-u.gap-uw));
    const double lowerCompression=positive(l.thickness+l.metric*(closure-l.gap-lw));
    return positive(strip->metric*closure-strip->gap0-.5*(u.metric*uw+l.metric*lw)
        -u.share*upperCompression-(1-l.share)*lowerCompression);
}
void advance(int n,const Site* sites,History* history,int m,const Strip* strips,StripHistory* sh,
        int d,const Direct* dry,double* dryWear,const double* mat,double* damage,double from,double to,
        int commit,Totals* out,int nb,const Bridge* bridges,BridgeHistory* bh,const Portal* portals,const Grip* grips,
        double* routes,double* extraSlip,LocalState* localState,LocalResult* local,
        FractureState* bridgeFracture,FractureState* stripFracture,double* routeCounts) {
    Totals t={0};
    t.fractureEventFraction=1;
    const double E=mat[0],yield=mat[1],H=mat[2],plasticLimit=mat[3],floor=mat[4];
    const double membraneE=mat[5],tearStress=mat[6],fracture=mat[7],mu=mat[8],jawK=mat[9];
    const int rigid=mat[14]>0,retained=mat[14]>1,effective=mat[15]>0;
    for (int i=0;i<n;i++) {damage[i]=0;extraSlip[i]=0;}
    double* predictedWear=damage+n+d;
    for(int i=0;i<d;i++) {
        const Direct a=dry[i];
        // One rigid hinge DOF has no finite dry sliding path beyond its first
        // blocking contact. Static reaction loads must not generate recession.
        predictedWear[i]=rigid?0:direct_wear(a.gap,a.rate,dryWear[i],from,to,effective?1:damage[n+i]);
    }
    // Solve the internal food coordinate once per site. Both interfaces and
    // the bridge grip limits use these same trial normal reactions. Speculative
    // evaluations never alter the accepted local state.
    for(int i=0;i<n;i++) {
        const Site a=sites[i];const History h=history[i];
        const double w=a.directIndex<0?0:predictedWear[(int)a.directIndex];
        const double depth=a.thickness+a.metric*(to-a.gap-w);
        const double ku=a.crushK/a.share,kl=a.crushK/(1-a.share);
        double peakReaction=0,separationRelease=0;
        local[i]=effective?effectiveLocalSolve(depth,localState[i],h.upperShear,h.lowerShear,h.plastic,
            a.thickness,E,yield,mat[16],a.shearU/a.area,a.shearL/a.area,a.cu,a.cl,mu,extraSlip+i,&peakReaction,&separationRelease):
            retained?localSolveRetained(depth,localState[i],h.upperShear,h.lowerShear,ku,kl,
            a.shearU/a.area,a.shearL/a.area,a.cu,a.cl,a.thickness,yield,2*H/a.thickness,plasticLimit*a.thickness/2,floor,mu):
            localSolve(depth,localState[i],h.upperShear,h.lowerShear,ku,kl,
            rigid?0:2*jawK*a.cu,rigid?0:2*jawK*a.cl,a.shearU/a.area,a.shearL/a.area,
            a.cu,a.cl,a.thickness,yield,2*H/a.thickness,plasticLimit*a.thickness/2,floor,mu);
        if(!local[i].converged)t.localFailures++;
        // With rigid caps the internal food centre must stay between them.
        // A collapsed half is a limit of this two-half representation, never
        // permission to move a tooth, erase food, or accept unbalanced loads.
        if(rigid&&!retained&&h.remaining>0&&
            max(local[i].state.xU,local[i].state.xL)>=.5*a.thickness-1e-10*max(1,a.thickness))
            t.foodPartitionLimits++;
        t.localFallbacks+=local[i].fallback;
        t.localResidual=max(t.localResidual,__builtin_fabs(local[i].equilibriumResidual)*a.area*(effective?1:h.remaining));
        if(effective){damage[i]=effectiveDamage(max(h.plastic,depth),a.thickness,E,yield,mat[16]);t.maxDamage=max(t.maxDamage,damage[i]);}
        if(effective)t.effectivePeakMoment+=a.area*a.radius*peakReaction;
        if(effective){t.localReleased+=a.area*separationRelease;t.effectiveSeparationRelease+=a.area*separationRelease;}
    }
    for (int i=0;i<m;i++) {
        const Strip a=strips[i]; StripHistory h=sh[i];
        const double height=stripHeight(&a,sites,predictedWear,to);
        const double length=__builtin_sqrt(a.span*a.span+height*height);
        const double rest=__builtin_sqrt(a.span*a.span+a.restHeight*a.restHeight);
        const double extension=positive(length-rest);
        const double maxExtension=max(h.maxExtension,extension);
        const FractureResult fr=fractureAdvance(extension,rest,membraneE,tearStress,fracture,stripFracture[i]);
        collectFracture(&fr,stripFracture[i],a.section,tearStress,fracture,&t);
        const double degradation=fr.damage;
        if(degradation>0) {
            if(degradation>=1)t.broken++;else t.softened++;
            damage[(int)a.upper]=max(damage[(int)a.upper],degradation);
            damage[(int)a.lower]=max(damage[(int)a.lower],degradation);
        }
        t.maxDamage=max(t.maxDamage,degradation);
        // A membrane can carry tension only along portions of a leaf supported
        // from opposite sides. Equal and opposite orbital reactions are imposed.
        const double tension=fr.traction*a.section;
        const double reaction=tension*height/length;
        const double fu=reaction/a.cu, fl=reaction/a.cl;
        const double oldHeight=stripHeight(&a,sites,dryWear,from);
        // Linear velocity through the supported strip gives half the relative
        // axial displacement to each interface. This is a prescribed food speed.
        const double arc=.5*(height-oldHeight);
        const double shear=E/2.6*a.area/a.halfThickness;
        double wu,wl;
        slip(arc*a.su,fu,h.oldUpper,mu,shear/a.cu,h.upperShear,&h.upperShear,&wu);
        const double tangential=slip(arc*a.sl,fl,h.oldLower,mu,shear/a.cl,h.lowerShear,&h.lowerShear,&wl);
        t.upperDose+=wu;t.lowerDose+=wl; t.stripMoment+=reaction*a.radius;
        t.frictionMoment+=tangential*a.sl*a.radius;
        t.upperProjected+=reaction;t.lowerProjected+=reaction;t.forceU+=fu;t.forceL+=fl;
        if(commit) {
            h.upperDose+=wu;h.lowerDose+=wl;h.oldUpper=fu;h.oldLower=fl;
            h.maxExtension=maxExtension;sh[i]=h;stripFracture[i]=fr.state;
        }
    }
    advanceBridges(nb,bridges,bh,portals,grips,sites,history,predictedWear,mat,local,to,commit,damage,extraSlip,routes,
        bridgeFracture,routeCounts,&t);
    for(int i=0;i<n;i++) {
        const Site a=sites[i]; History h=history[i];
        const LocalResult r=local[i];
        const double w=a.directIndex<0?0:predictedWear[(int)a.directIndex];
        const double w0=a.directIndex<0?0:dryWear[(int)a.directIndex];
        const double weight=a.area*(effective?1:h.remaining),plastic=r.state.pU+r.state.pL;
        const double fu=weight*r.pressureU/a.cu,fl=weight*r.pressureL/a.cl;
        const double wu=weight*r.doseU,wl=weight*r.doseL;
        t.upperDose+=wu;t.lowerDose+=wl;
        t.localMoment+=weight*r.pressureL*a.radius;
        t.frictionMoment+=weight*r.shearL*a.sl*a.radius;
        t.upperProjected+=weight*r.pressureU;t.lowerProjected+=weight*r.pressureL;
        t.forceU+=fu;t.forceL+=fl;
        t.localWork+=weight*r.work;
        t.localPlastic+=weight*r.plasticDissipation;
        t.localFriction+=weight*r.frictionDissipation;
        if(effective)t.localReleased+=a.area*extraSlip[i];
        // Work released by prescribed recession of the opposing tooth caps is
        // separate from food crushing/friction. Direct wear remains its own law.
        t.localGeometryWork+=weight*r.reaction*a.metric*(w-w0);
        // Historical coverage decay is an explicit comparison only: it has no
        // collision-certified path, destination or displaced material field.
        // Retained mode keeps broken fragments in compression and never calls
        // this loss rule. Fracture alone cannot expose an empty tooth surface.
        if(commit) {
            if(!effective&&mat[10]>0){
                const double slipDistance=r.slipU+r.slipL+extraSlip[i];
                const double escape=h.remaining*min(1,damage[i]*plastic/(plasticLimit*a.thickness)*slipDistance/a.exitDistance);
                h.remaining-=escape;t.outflow+=escape*a.area*a.thickness;
                t.localReleased+=escape*a.area*r.storedEnergy;
            }
            if(effective){h.plastic=max(h.plastic,a.thickness+a.metric*(to-a.gap-w));h.remaining=1-damage[i];}
            else h.plastic=plastic;
            h.upperDose+=wu;h.lowerDose+=wl;h.oldUpper=fu;h.oldLower=fl;
            h.upperShear=r.eU;h.lowerShear=r.eL;history[i]=h;localState[i]=r.state;
        }
        t.localStored+=a.area*(effective?1:h.remaining)*r.storedEnergy;
    }
    for(int i=0;i<d;i++) {
        const Direct a=dry[i];
        // Erosion is committed after the load evaluation. For each step, dry
        // contact uses the same PRE-step coverage as the reported food force.
        const double exposed=effective||a.site<0?1:damage[n+i];
        if (exposed<=0) continue;
        const double wear=predictedWear[i];
        const double force=rigid?0:positive(to-a.gap-wear)*a.normalRate*jawK*a.area*exposed;
        t.directN+=force;t.directMoment+=force*a.lever;
        if(effective){const double oldForce=positive(from-a.gap-dryWear[i])*a.normalRate*jawK*a.area;
            t.effectivePeakMoment+=max(force,oldForce)*a.lever;}
        if(commit)dryWear[i]=wear;
    }
    *out=t;
}
void captureExposure(int n,int d,const Direct* dry,const History* h,double* scratch){
    for(int i=0;i<d;i++)scratch[n+i]=dry[i].site<0?1:1-h[(int)dry[i].site].remaining;
}

/* Rigid-contact diagnostic, evaluated only at accepted poses. Food packing is
 * an explicit validity limit of this finite-thickness food law, not a new
 * infinite-strength food reaction or permission to puncture/remove material.
 * out[0:2] are the first tooth touch and retained-food packing closures. */
void rigidLimits(int n,const Site* sites,const History* history,int d,const Direct* dry,
        double floor,double* out){
    out[0]=out[1]=__builtin_inf();
    for(int i=0;i<d;i++)out[0]=min(out[0],dry[i].gap);
    for(int i=0;i<n;i++)if(history[i].remaining>0&&__builtin_isfinite(sites[i].gap))
        out[1]=min(out[1],sites[i].gap-floor*sites[i].thickness/sites[i].metric);
}

/* Select an explicit nonnegative force distribution at zero-gap exposed
 * contacts: minimize sum(F_i^2/A_i)/2 subject to sum(lever_i*F_i)=moment.
 * This is a numerical selection among rigid equilibria, not tooth elasticity.
 * No band of near contacts, indentation, sliding, or wear is introduced.
 * out: area, peak pressure, force, moment, active count, max geometric overlap. */
void rigidReactions(int d,const Direct* dry,const History* history,double q,
        double moment,double tolerance,double* forces,double* out){
    for(int j=0;j<6;j++)out[j]=0;
    double denominator=0;
    for(int i=0;i<d;i++){
        const Direct a=dry[i];
        const double exposed=a.site<0?1:1-history[(int)a.site].remaining;
        forces[i]=0;out[5]=max(out[5],positive(q-a.gap));
        if(__builtin_fabs(q-a.gap)<=tolerance&&a.lever>0&&exposed>0){
            const double area=a.area*exposed;
            denominator+=area*a.lever*a.lever;out[0]+=area;out[4]++;
        }
    }
    if(!(denominator>0)||!(moment>0))return;
    for(int i=0;i<d;i++){
        const Direct a=dry[i];
        const double exposed=a.site<0?1:1-history[(int)a.site].remaining;
        if(__builtin_fabs(q-a.gap)<=tolerance&&a.lever>0&&exposed>0){
            const double area=a.area*exposed,force=moment*area*a.lever/denominator;
            forces[i]=force;out[1]=max(out[1],force/area);
            out[2]+=force;out[3]+=force*a.lever;
        }
    }
}

/* Static reaction on packed retained food. Minimize integral(p^2 dA)/2
 * subject to the remaining hinge torque. This selects a rigid equilibrium,
 * not an extrapolated leaf modulus/strength. No displacement, work, sliding,
 * wear or material transport is generated by this static reaction. */
void rigidFoodReactions(int n,const Site* sites,const History* history,double q,
        double floor,double moment,double tolerance,double* pressures,double* out){
    for(int j=0;j<7;j++)out[j]=0;
    double denominator=0;
    for(int i=0;i<n;i++){
        const Site a=sites[i];const double area=a.area*history[i].remaining;
        const double bound=a.gap-floor*a.thickness/a.metric;
        pressures[i]=0;
        if(area>0&&a.radius>0&&__builtin_fabs(q-bound)<=tolerance){
            denominator+=area*a.radius*a.radius;out[0]+=area;out[5]++;
        }
    }
    if(!(denominator>0)||!(moment>0))return;
    for(int i=0;i<n;i++){
        const Site a=sites[i];const double area=a.area*history[i].remaining;
        const double bound=a.gap-floor*a.thickness/a.metric;
        if(area>0&&a.radius>0&&__builtin_fabs(q-bound)<=tolerance){
            const double pressure=moment*a.radius/denominator,projected=pressure*area;
            pressures[i]=pressure;out[1]=max(out[1],pressure);
            out[2]+=projected/a.cu;out[3]+=projected/a.cl;out[4]+=projected*a.radius;
            out[6]+=projected;
        }
    }
}
